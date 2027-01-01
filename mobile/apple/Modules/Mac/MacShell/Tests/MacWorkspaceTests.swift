import AppKit
import MacKit
@testable import MacShell
import XCTest

/// The workspaces of a window and the panes they are split into.
@MainActor
final class MacWorkspaceTests: XCTestCase {

    // MARK: - Panes
    func testEachAddedPaneGetsAnEvenShareAndNoMoreThanFourFit() {
        let window = window(.inbox)
        for _ in 1..<MacWorkspace.paneLimit { window.addSplit() }
        assert(window, shares: [0.25, 0.25, 0.25, 0.25])
        XCTAssertFalse(window.canSplit)
        window.addSplit()
        XCTAssertEqual(window.panes.count, MacWorkspace.paneLimit)
        XCTAssertEqual(window.activeWorkspace.focusedIndex, 3)
    }

    func testAPaneAddedBesideUnevenOnesKeepsTheirProportions() {
        let window = window(.inbox)
        window.addSplit()
        window.resize(edgeAfter: 0, by: 0.2, minimum: 0.1)
        assert(window, shares: [0.7, 0.3])
        window.addSplit()
        assert(window, shares: [0.7 / 1.5, 0.3 / 1.5, 0.5 / 1.5])
    }

    func testAResizeMovesOneEdgeStopsAtTheNarrowestAndCanBeEvenedOut() {
        let window = window(.inbox)
        window.addSplit()
        window.addSplit()
        window.resize(edgeAfter: 0, by: 1, minimum: 0.2)
        assert(window, shares: [2.0 / 3 - 0.2, 0.2, 1.0 / 3])
        window.equalizeSplits()
        window.focusPane(number: 3)
        window.resizeFocusedPane(by: 0.05)
        assert(window, shares: [1.0 / 3, 1.0 / 3 - 0.05, 1.0 / 3 + 0.05])
    }

    func testClosingTheLastTabOfAPaneClosesThePaneAndTheTabCanBeReopened() {
        let window = window(.inbox)
        window.addSplit()
        window.open(.trash)
        window.closeFront()
        XCTAssertFalse(window.isSplit)
        XCTAssertEqual(pages(window), [.inbox])
        assert(window, shares: [1])
        window.reopenTab()
        XCTAssertTrue(window.allTabs.contains { $0.pages.current.destination == .trash })
    }

    func testATabMovesToThePaneBesideAndBeyondTheLastOneOpensAPane() {
        let window = window(.inbox)
        window.newTab(.trash)
        window.moveActiveTab(panes: 1)
        XCTAssertEqual(window.panes.map { $0.tabs.map(\.pages.current.destination) }, [[.inbox], [.trash]])
        window.moveActiveTab(panes: -1)
        XCTAssertEqual(window.panes.map { $0.tabs.map(\.pages.current.destination) }, [[.inbox, .trash]])
        XCTAssertEqual(window.current.destination, .trash)
    }

    func testOnlyThePageOfTheFocusedPaneTakesTheKeys() {
        let window = window(.inbox)
        let first = window.current.context
        window.addSplit()
        let second = window.current.context
        XCTAssertTrue(first.isCovered)
        XCTAssertFalse(second.isCovered)
        XCTAssertTrue(first.isActive)
        window.focusPane(steps: 1)
        XCTAssertFalse(first.isCovered)
        XCTAssertTrue(second.isCovered)
    }

    // MARK: - Workspaces
    func testEachWorkspaceKeepsItsPanesAndTabsWhileAnotherIsInFront() {
        let window = window(.inbox)
        window.addSplit()
        window.newWorkspace()
        window.open(.trash)
        XCTAssertEqual(window.workspaces.map(\.panes.count), [2, 1])
        window.selectWorkspace(steps: 1)
        XCTAssertTrue(window.isSplit)
        window.selectWorkspace(number: 9)
        XCTAssertEqual(window.current.destination, .trash)
        window.closeActiveWorkspace()
        XCTAssertEqual(window.workspaces.map(\.panes.count), [2])
    }

    func testWorkspacesAndPanesComeBackFromTheSnapshot() throws {
        let window = window(.inbox)
        window.addSplit()
        window.open(.trash)
        window.resize(edgeAfter: 0, by: 0.2, minimum: 0.1)
        window.focusPane(number: 1)
        window.newWorkspace()
        window.open(.habits)
        window.selectWorkspace(number: 1)
        let stored = try JSONEncoder().encode(window.snapshot)
        let back = MacWindowModel(shell: nil, snapshot: try JSONDecoder().decode(MacWindowSnapshot.self, from: stored))
        XCTAssertEqual(back.snapshot, window.snapshot)
        assert(back, shares: [0.7, 0.3])
        XCTAssertEqual(back.current.destination, .inbox)
        XCTAssertEqual(back.workspaces.count, 2)
    }

    func testAWorkspaceMovesAlongTheRowOrIntoAWindowOfItsOwn() {
        let window = window(.inbox)
        window.newWorkspace()
        window.open(.trash)
        window.moveWorkspace(window.activeWorkspaceId, to: 0)
        XCTAssertEqual(window.workspaces.map(\.panes[0].activeTab.pages.current.destination), [.trash, .inbox])
        var opened: MacWindowModel?
        window.openWindow = { opened = $0 }
        window.moveWorkspaceToNewWindow(window.activeWorkspaceId)
        XCTAssertEqual(opened?.current.destination, .trash)
        XCTAssertEqual(window.current.destination, .inbox)
        XCTAssertEqual(window.workspaces.count, 1)
    }

    func testADraggedTabJoinsThePaneUnderItOrLeavesForAWindowOfItsOwn() {
        let window = window(.inbox)
        window.addSplit()
        window.newTab(.trash)
        let host = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: .titled, backing: .buffered,
            defer: true
        )
        host.isReleasedWhenClosed = false
        for (index, pane) in window.panes.enumerated() {
            let view = NSView(frame: NSRect(x: index * 200, y: 0, width: 200, height: 300))
            host.contentView?.addSubview(view)
            window.paneViews[pane.id] = { view }
        }
        var opened: MacWindowModel?
        window.openWindow = { opened = $0 }
        window.drop(window.activeTabId, isOutside: false, at: NSPoint(x: 50, y: 100))
        XCTAssertEqual(window.panes.map(\.tabs.count), [2, 1])
        window.drop(window.activeTabId, isOutside: true, at: NSPoint(x: 900, y: 100))
        XCTAssertEqual(opened?.current.destination, .trash)
        XCTAssertEqual(window.panes.map(\.tabs.count), [1, 1])
    }

    func testTheKeyboardNarrowsAPaneNoFurtherThanADragDoes() {
        let window = window(.inbox)
        window.addSplit()
        window.paneAreaWidth = 1200
        for _ in 0..<20 { window.resizeFocusedPane(by: -0.05) }
        assert(window, shares: [1 - 280.0 / 1200, 280.0 / 1200])
    }

    func testAWindowThatClosesEndsItsSearch() {
        let window = window(.inbox)
        window.find()
        window.retire()
        XCTAssertNil(window.finding)
    }

    func testGoingToAnotherPaneEndsTheSearch() {
        let window = window(.inbox)
        window.addSplit()
        window.find()
        window.focusPane(steps: 1)
        XCTAssertNil(window.finding)
    }

    func testAStoredWindowKeepsItsFrontPaneAndWorkspaceWhenEarlierOnesCannotBeRead() throws {
        let window = window(.inbox)
        window.addSplit()
        window.open(.trash)
        let data = try JSONEncoder().encode(window.snapshot)
        var stored = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var workspace = try XCTUnwrap((stored["workspaces"] as? [[String: Any]])?.first)
        let panes = try XCTUnwrap(workspace["panes"] as? [[String: Any]])
        workspace["panes"] = [["unread": true]] + panes
        workspace["focused"] = 2
        stored["workspaces"] = [["unread": true], workspace]
        stored["activeWorkspace"] = 1
        let read = try JSONDecoder().decode(
            MacWindowSnapshot.self, from: JSONSerialization.data(withJSONObject: stored)
        )
        XCTAssertEqual(MacWindowModel(shell: nil, snapshot: read).current.destination, .trash)
    }

    func testASearchReadsThePeekWhileOneIsOpen() {
        let window = window(.inbox)
        let pane = window.focusedPaneId
        let page = NSView()
        let peek = MacPagesView()
        window.paneViews[pane] = { page }
        window.peekViews[pane] = { peek }
        XCTAssertIdentical(window.searched(in: pane), page)
        peek.show(MacPageEntry(.trash, placement: .peek), keep: []) { _ in NSView() }
        XCTAssertIdentical(window.searched(in: pane), peek)
    }

    func testTheWorkspaceInFrontStaysInFrontWhenOneBeforeItCannotBeRead() {
        let window = window(.inbox)
        window.newWorkspace()
        window.open(.trash)
        let snapshot = window.snapshot
        let unreadable = MacWindowSnapshot.Workspace(panes: [], focused: 0)
        let stored = MacWindowSnapshot(
            frame: nil, workspaces: [unreadable] + snapshot.workspaces, activeWorkspace: 2, isSempOpen: false
        )
        XCTAssertEqual(MacWindowModel(shell: nil, snapshot: stored).current.destination, .trash)
    }

    // MARK: - Helpers
    private func assert(
        _ window: MacWindowModel, shares: [Double], file: StaticString = #filePath, line: UInt = #line
    ) {
        let now = window.activeWorkspace.fractions
        XCTAssertEqual(now.count, shares.count, file: file, line: line)
        for (share, expected) in zip(now, shares) {
            XCTAssertEqual(share, expected, accuracy: 0.0001, file: file, line: line)
        }
    }
}
