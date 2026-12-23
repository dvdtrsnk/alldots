import CoreKit
import MacKit
@testable import MacShell
import XCTest

/// A page asks its window for something when the server answers, and by then the person may be elsewhere.
@MainActor
final class MacPlaceNavigationTests: XCTestCase {

    private let task = MacDestination.item(kind: .task, id: "t")
    private let window = MacWindowModel(shell: nil, destination: .inbox)

    // MARK: - Leaving
    func testAPageThatLeavesBehindAnotherTabLeavesItsOwnTab() {
        window.open(.project(id: "p"))
        let page = window.navigation(of: window.current)
        window.newTab(.habits)
        page.leave()
        XCTAssertEqual(shown, [.inbox, .habits])
        XCTAssertEqual(window.current.destination, .habits)
        page.leave()
        XCTAssertEqual(shown, [.inbox, .habits], "It left already")
    }

    func testAPageThatWasGoneBackFromLeavesTheHistoryAndNotThePageInFront() {
        window.open(.project(id: "p"))
        let page = window.navigation(of: window.current)
        window.goBack()
        page.leave()
        XCTAssertEqual(shown, [.inbox])
        XCTAssertFalse(window.canGoForward)
    }

    func testAPageBeforeTheOneInFrontLeavesTheHistoryAndTheOneInFrontStays() {
        window.open(.project(id: "p"))
        let page = window.navigation(of: window.current)
        window.open(.habits)
        page.leave()
        XCTAssertEqual(shown, [.habits])
        window.goBack()
        XCTAssertEqual(shown, [.inbox])
    }

    func testAPageOfAPeekBehindAnotherTabClosesItsOwnPeek() throws {
        window.open(task, .peek)
        let page = window.navigation(of: try XCTUnwrap(window.activeTab.peek?.current))
        window.newTab(.habits)
        window.open(.item(kind: .event, id: "e"), .peek)
        page.leave()
        XCTAssertNil(window.tabs[0].peek)
        XCTAssertNotNil(window.activeTab.peek)
    }

    func testThePeekBelongsToThePageItWasOpenedFrom() throws {
        window.open(task, .peek)
        let peek = window.navigation(of: try XCTUnwrap(window.activeTab.peek?.current))
        let id = window.activeTab.peek?.current.id
        window.open(.habits)
        XCTAssertNil(window.activeTab.peek, "Another page of the tab has none")
        window.goBack()
        XCTAssertEqual(window.activeTab.peek?.current.id, id, "Going back brings it back")
        window.goForward()
        peek.leave()
        window.goBack()
        XCTAssertNil(window.activeTab.peek, "What it showed went meanwhile")
    }

    // MARK: - Links
    func testAPageOpensItsLinkInItsOwnTabAndOnlyWhileItIsTheOneShown() {
        let page = window.navigation(of: window.current)
        window.newTab(.habits)
        page.open(.trash, .current)
        XCTAssertEqual(shown, [.trash, .habits])
        XCTAssertEqual(window.current.destination, .habits)
        page.open(.recordings, .current)
        page.goBack()
        XCTAssertEqual(shown, [.trash, .habits])
    }

    func testAPageOfAPeekThatWasClosedOpensAndClosesNothing() throws {
        window.open(task, .peek)
        let page = window.navigation(of: try XCTUnwrap(window.activeTab.peek?.current))
        window.open(.item(kind: .event, id: "e"), .peek)
        page.closePeek()
        page.open(.trash, .current)
        XCTAssertEqual(window.activeTab.peek?.entries.map(\.destination), [.item(kind: .event, id: "e")])
        XCTAssertEqual(shown, [.inbox])
    }

    // MARK: - Steps
    func testThePeekGoesThroughTheListBesideItAndStopsAtItsEnds() throws {
        let list = (1...3).map { MacDestination.item(kind: .task, id: "\($0)") }
        window.current.context.setOrder(list)
        window.open(task, .peek)
        XCTAssertFalse(window.canStepPeek(1), "The peek shows nothing of the list")
        window.open(list[1], .peek)
        XCTAssertTrue(window.canStepPeek(1) && window.canStepPeek(-1))
        window.stepPeek(1)
        XCTAssertEqual(window.activeTab.peek?.entries.map(\.destination), [list[2]], "A step is no page of the history")
        XCTAssertFalse(window.canStepPeek(1))
        window.stepPeek(1)
        XCTAssertEqual(window.activeTab.peek?.current.destination, list[2])
    }

    // MARK: - Swipes
    func testASwipeGoesOnlyWhereThePlaceHasAPage() throws {
        window.open(.habits)
        XCTAssertNil(window.swipeAction(.forward, on: window.current))
        try XCTUnwrap(window.swipeAction(.back, on: window.current))()
        XCTAssertEqual(shown, [.inbox])
        XCTAssertNil(window.swipeAction(.back, on: window.current))
        XCTAssertNotNil(window.swipeAction(.forward, on: window.current))
    }

    // MARK: - As a page
    func testThePeekOpensAsAPageInTheTabUnderItAndTheSempPanelInANewOne() throws {
        window.open(task, .peek)
        window.navigation(of: try XCTUnwrap(window.activeTab.peek?.current)).openAsPage(task, nil)
        XCTAssertNil(window.activeTab.peek)
        XCTAssertEqual(shown, [task])
        window.showSemp(.approvals)
        window.navigation(of: try XCTUnwrap(window.panel?.current)).openAsPage(.semp(.approvals), nil)
        XCTAssertFalse(window.isSempOpen)
        XCTAssertEqual(shown, [task, .semp(.approvals)])
    }

    // MARK: - Moved pages
    func testAPageMovedToAnotherWindowActsOnThatOne() throws {
        var opened: MacWindowModel?
        window.openWindow = { opened = $0 }
        window.newTab(.habits)
        _ = window.navigation(of: window.current)
        window.moveToNewWindow(window.activeTabId)
        let other = try XCTUnwrap(opened)
        other.navigation(of: other.current).open(.trash, .current)
        XCTAssertEqual(other.current.destination, .trash)
        XCTAssertEqual(shown, [.inbox])
    }

    // MARK: - Quick create
    func testAQuickCreatePanelOpensWhatItMadeInTheTabItWasOpenedOver() throws {
        window.create(.project())
        let creation = try XCTUnwrap(window.creating)
        window.newTab(.habits)
        creation.endCreate()
        XCTAssertNil(window.creating)
        creation.open(.project(id: "p"), .current)
        XCTAssertEqual(shown, [.project(id: "p"), .habits])
    }

    func testAQuickCreatePanelThePersonClosedNeitherOpensItsThingNorClosesTheNextPanel() throws {
        window.create(.project())
        let closed = try XCTUnwrap(window.creating)
        window.endCreate()
        window.create(.task())
        closed.endCreate()
        closed.open(.project(id: "p"), .current)
        XCTAssertEqual(window.creating?.what, .task())
        XCTAssertEqual(shown, [.inbox])
    }

    func testAPanelWithADraftAsksBeforeItGoesAndTheOneWithoutDoesNot() throws {
        window.create(.task())
        let draft = try XCTUnwrap(window.creating)
        draft.hasDraft = { true }
        window.closeFront()
        XCTAssertTrue(window.isDiscarding)
        XCTAssertTrue(window.creating === draft)
        window.keepDraft()
        window.create(.event())
        XCTAssertTrue(window.creating === draft, "The next panel waits for the answer")
        window.discardDraft()
        XCTAssertEqual(window.creating?.what, .event())
        window.closeFront()
        XCTAssertNil(window.creating)
        XCTAssertEqual(shown, [.inbox])
    }

    func testAWindowWithADraftClosesOnlyOnceThePersonLetItGo() throws {
        var closed = 0
        XCTAssertTrue(window.mayClose { closed += 1 })
        window.create(.capture)
        let capture = try XCTUnwrap(window.creating)
        XCTAssertTrue(window.mayClose { closed += 1 }, "An empty panel is no draft")
        capture.holdsDraft(true)
        XCTAssertFalse(window.mayClose { closed += 1 }, "A file alone is one")
        window.keepDraft()
        XCTAssertEqual(closed, 0)
        XCTAssertTrue(window.creating === capture)
        XCTAssertFalse(window.mayClose { closed += 1 })
        window.discardDraft()
        XCTAssertEqual(closed, 1)
        XCTAssertNil(window.creating)
    }

    func testWhoAskedAboutTheDraftBeforeIsToldThatItStays() async throws {
        window.create(.task())
        try XCTUnwrap(window.creating).holdsDraft(true)
        let window = window
        let first = Task { await window.letDraftGo() }
        while !window.isDiscarding { await Task.yield() }
        let second = Task { await window.letDraftGo() }
        let isFirstGone = await first.value
        XCTAssertFalse(isFirstGone)
        window.discardDraft()
        let isSecondGone = await second.value
        XCTAssertTrue(isSecondGone)
    }

    // MARK: - Commands
    func testACommandIsThatOfItsOwnPageWhenTwoInFrontOfferTheSame() throws {
        var ran: [String] = []
        let command = { (page: String) in MacCommand("item.delete", title: "Delete") { ran.append(page) } }
        window.open(task, .peek)
        let peek = try XCTUnwrap(window.activeTab.peek?.current.context)
        let tab = window.current.context
        tab.setCommands([command("tab")], owner: UUID())
        peek.setCommands([command("peek")], owner: UUID())
        window.command("item.delete", of: tab)?.action()
        window.command("item.delete", of: peek)?.action()
        XCTAssertEqual(ran, ["tab", "peek"])
        window.closePeek()
        XCTAssertNil(window.command("item.delete", of: peek), "It is not in front any more")
        window.toggleSearch()
        XCTAssertNil(window.command("item.delete", of: tab), "A panel floats over it")
    }

    func testAMessageKeepsItselfAndIsNotAskedAbout() throws {
        window.create(.mail())
        try XCTUnwrap(window.creating).hasDraft = { true }
        window.toggleSearch()
        XCTAssertTrue(window.isSearching)
        XCTAssertNil(window.creating)
    }

    func testThePagesInFrontKnowWhenAPanelFloatsOverThem() {
        window.toggleSearch()
        XCTAssertTrue(window.current.context.isCovered)
        window.closeFront()
        XCTAssertFalse(window.current.context.isCovered)
        XCTAssertEqual(shown, [.inbox])
    }

    func testAPageDoesNotCloseTheQuickCreatePanel() {
        window.create(.task())
        window.navigation(of: window.current).endCreate()
        XCTAssertNotNil(window.creating)
    }

    // MARK: - Semp
    func testSempIsOfferedTheThingInThePeekAndThatOfThePageOnceItCloses() throws {
        window.showSemp()
        window.current.context.setSubject(SempTarget(kind: .project, title: "Page"))
        window.open(task, .peek)
        XCTAssertNil(window.sempObjects.subject)
        let peek = try XCTUnwrap(window.activeTab.peek?.current)
        peek.context.setSubject(SempTarget(kind: .task, title: "Peek"))
        XCTAssertEqual(window.sempObjects.subject?.title, "Peek")
        window.navigation(of: peek).leave()
        XCTAssertEqual(window.sempObjects.subject?.title, "Page")
    }

    // MARK: - Reading
    private var shown: [MacDestination] { window.tabs.map(\.pages.current.destination) }
}
