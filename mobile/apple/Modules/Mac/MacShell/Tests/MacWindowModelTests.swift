import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacWindowModelTests: XCTestCase {

    // MARK: - History
    func testPagesOpenedInTheTabMakeAHistoryAndAVisitAfterGoingBackReplacesWhatWasAhead() {
        let window = window(.inbox)
        window.open(.habits)
        window.open(.habits)
        window.open(.recordings)
        XCTAssertEqual(history(window), [.inbox, .habits, .recordings])
        window.goBack()
        XCTAssertTrue(window.canGoForward)
        window.open(.trash)
        XCTAssertEqual(history(window), [.inbox, .habits, .trash])
        XCTAssertFalse(window.canGoForward)
    }

    func testAPageThatLeavesIsNotGoneBackToAndTheFirstOneLeavesTheStartPage() {
        let window = window(.inbox)
        window.open(.project(id: "p"))
        window.navigation(of: window.current).leave()
        XCTAssertEqual(history(window), [.inbox])
        window.navigation(of: window.current).leave()
        XCTAssertEqual(history(window), [.start])
    }

    func testAPageBehindLeavesOnItsOwnAndThePagesInFrontStay() throws {
        let window = window(.inbox)
        window.open(.recordings)
        let list = window.current
        window.open(.transcript(recordingId: "r"))
        let transcript = window.current
        window.newTab(.habits)
        let habits = window.current
        window.newTab(.trash)
        window.open(.item(kind: .task, id: "t"), .peek)
        let peek = try XCTUnwrap(window.activeTab.peek?.current)
        window.navigation(of: list).leave()
        XCTAssertEqual(window.tabs[0].pages.entries.map(\.destination), [.inbox, .transcript(recordingId: "r")])
        XCTAssertEqual(window.tabs[0].pages.current.destination, .transcript(recordingId: "r"))
        window.navigation(of: transcript).leave()
        window.navigation(of: habits).leave()
        XCTAssertEqual(pages(window), [.inbox, .start, .trash])
        XCTAssertNotNil(window.activeTab.peek)
        window.navigation(of: peek).leave()
        XCTAssertNil(window.activeTab.peek)
        XCTAssertEqual(window.current.destination, .trash)
    }

    func testAPageGoneBackToIsTheSamePageAndNotANewOne() {
        let window = window(.inbox)
        let first = window.current.id
        window.open(.habits)
        window.goBack()
        XCTAssertEqual(window.current.id, first)
        XCTAssertTrue(window.mounted.contains(first))
    }

    // MARK: - Tabs
    func testTabsOpenedBehindStandInTheirOrderAfterTheActiveOneAndLeaveItInFront() {
        let window = window(.inbox)
        window.open(.trash, .newTab)
        window.selectTab(number: 1)
        window.open(.habits, .backgroundTab)
        window.open(.recordings, .backgroundTab)
        XCTAssertEqual(pages(window), [.inbox, .habits, .recordings, .trash])
        XCTAssertEqual(window.current.destination, .inbox)
    }

    func testClosingATabReturnsToTheOneItWasOpenedFromAndOtherwiseToItsNeighbour() {
        let window = window(.inbox)
        window.newTab(.habits)
        window.newTab(.trash)
        window.selectTab(number: 1)
        window.newTab()
        window.closeActiveTab()
        XCTAssertEqual(window.current.destination, .inbox)
        window.closeActiveTab()
        XCTAssertEqual(window.current.destination, .habits)
    }

    func testAClosedTabComesBackToItsPlaceWithItsHistory() {
        let window = window(.inbox)
        window.newTab(.habits)
        window.open(.trash)
        window.newTab(.recordings)
        window.selectTab(number: 2)
        window.closeActiveTab()
        XCTAssertEqual(pages(window), [.inbox, .recordings])
        window.reopenTab()
        XCTAssertEqual(pages(window), [.inbox, .trash, .recordings])
        XCTAssertEqual(history(window), [.habits, .trash])
        XCTAssertFalse(window.canReopen)
    }

    func testClosingTheLastTabClosesTheWindow() {
        let window = window(.inbox)
        var closed = 0
        window.closeWindow = { closed += 1 }
        window.closeActiveTab()
        XCTAssertEqual(closed, 1)
    }

    func testSelectingGoesAroundAndNineIsTheLastTab() {
        let window = window(.inbox)
        window.newTab(.habits)
        window.newTab(.trash)
        window.selectTab(steps: 1)
        XCTAssertEqual(window.activeIndex, 0)
        window.selectTab(steps: -1)
        XCTAssertEqual(window.activeIndex, 2)
        window.selectTab(number: 1)
        window.selectTab(number: 9)
        XCTAssertEqual(window.activeIndex, 2)
        window.selectTab(number: 5)
        XCTAssertEqual(window.activeIndex, 2)
    }

    func testPinnedTabsStayInFrontOfTheOthersWhereverATabIsMovedAndSurviveClosingTheOthers() {
        let window = window(.inbox)
        window.newTab(.habits)
        window.newTab(.trash)
        window.togglePin(window.tabs[2].id)
        XCTAssertEqual(pages(window), [.trash, .inbox, .habits])
        window.move(window.tabs[2].id, to: 0)
        XCTAssertEqual(pages(window), [.trash, .habits, .inbox])
        window.closeOthers(window.tabs[1].id)
        XCTAssertEqual(pages(window), [.trash, .habits])
    }

    func testClosingToTheRightTakesTheFrontWithIt() {
        let window = window(.inbox)
        window.newTab(.habits)
        window.newTab(.trash)
        window.closeToTheRight(of: window.tabs[0].id)
        XCTAssertEqual(pages(window), [.inbox])
        XCTAssertEqual(window.current.destination, .inbox)
    }

    func testATabMovedToANewWindowKeepsItsHistory() {
        let window = window(.inbox)
        window.newTab(.habits)
        window.open(.trash)
        var opened: MacWindowModel?
        window.openWindow = { opened = $0 }
        window.moveToNewWindow(window.tabs[1].id)
        XCTAssertEqual(pages(window), [.inbox])
        XCTAssertEqual(opened.map(history), [.habits, .trash])
    }

    // MARK: - Panels
    func testALinkInThePeekStaysInThePeekAndALinkOutOfTheSempPanelOpensBesideIt() throws {
        let window = window(.tasks())
        window.open(.item(kind: .task, id: "t1"), .peek)
        let task = try peekPage(window)
        window.navigation(of: task).open(.item(kind: .event, id: "e1"), .current)
        XCTAssertEqual(window.activeTab.peek?.entries.map(\.destination), [
            .item(kind: .task, id: "t1"), .item(kind: .event, id: "e1")
        ])
        XCTAssertEqual(window.activeTab.peek?.current.context.canGoBack, true)
        window.showSemp()
        let chat = try XCTUnwrap(window.panel?.current)
        window.navigation(of: chat).open(.project(id: "p1"), .current)
        XCTAssertEqual(window.current.destination, .project(id: "p1"))
        window.navigation(of: chat).open(.semp(.chats), .current)
        XCTAssertEqual(window.panel?.current.destination, .semp(.chats))
        window.goBack()
        window.navigation(of: try peekPage(window)).leave()
        XCTAssertEqual(window.activeTab.peek?.current === task, true)
        window.navigation(of: task).leave()
        XCTAssertNil(window.activeTab.peek)
    }

    func testTheSempPanelOpensAgainOnTheChatItShowedAndTakesTheObjectsItIsGiven() {
        let window = window(.inbox)
        window.showSemp(.thread(id: "t"))
        let chat = window.panel?.current.id
        window.toggleSemp()
        XCTAssertFalse(window.isSempOpen)
        window.navigation(of: window.current).showSemp(nil, about: [SempTarget(kind: .task, title: "Call")])
        XCTAssertEqual(window.panel?.current.id, chat)
        XCTAssertEqual(window.sempObjects.take().map(\.title), ["Call"])
    }

    func testInANarrowWindowThePeekTakesThePlaceOfTheSempPanel() {
        let window = window(.inbox)
        window.showsOnePanel = true
        window.showSemp()
        window.open(.item(kind: .task, id: "t"), .peek)
        XCTAssertFalse(window.isSempOpen)
    }

    func testOnlyThePagesInFrontAreActive() {
        let window = window(.inbox)
        let inbox = window.current.context
        window.newTab(.habits)
        XCTAssertFalse(inbox.isActive)
        XCTAssertTrue(window.current.context.isActive)
        window.selectTab(number: 1)
        XCTAssertTrue(inbox.isActive)
    }

    func testEscapeClosesWhatIsOnTopAndThenNothing() {
        let window = window(.inbox)
        window.open(.item(kind: .task, id: "t"), .peek)
        window.toggleSearch()
        XCTAssertTrue(window.escape())
        XCTAssertFalse(window.isSearching)
        XCTAssertTrue(window.escape())
        XCTAssertNil(window.activeTab.peek)
        XCTAssertFalse(window.escape())
    }

    func testSettingsOpenInTheirWindowAndNeverInATab() {
        let window = window(.inbox)
        var opened: [MacSettingsPage] = []
        window.openSettings = { opened.append($0) }
        window.open(.settings(.devices), .newTab)
        XCTAssertEqual(opened, [.devices])
        XCTAssertEqual(pages(window), [.inbox])
    }

    func testOnlyThePagesShownLatelyStayMounted() {
        let window = window(.inbox)
        let first = window.current.id
        for number in 1...20 { window.open(.project(id: "\(number)")) }
        XCTAssertFalse(window.mounted.contains(first))
        XCTAssertTrue(window.mounted.contains(window.current.id))
        XCTAssertEqual(window.mounted.count, 12)
    }

    func testThePagePeekedAtAlreadyComesOutFromUnderTheSempPanel() throws {
        let window = window(.inbox)
        window.showsOnePanel = true
        window.open(.item(kind: .task, id: "t"), .peek)
        window.showSemp()
        let panel = try XCTUnwrap(window.panel?.current.context)
        XCTAssertTrue(panel.isActive)
        window.open(.item(kind: .task, id: "t"), .peek)
        XCTAssertFalse(window.isSempOpen)
        XCTAssertFalse(panel.isActive)
    }

    func testAPeekUnderTheSempPanelIsNotInFront() throws {
        let window = window(.inbox)
        window.open(.item(kind: .task, id: "t"), .peek)
        window.showSemp()
        let peek = try XCTUnwrap(window.activeTab.peek?.current.context)
        XCTAssertTrue(peek.isActive)
        window.showsOnePanel = true
        XCTAssertFalse(peek.isActive)
        XCTAssertFalse(window.frontContexts.contains { $0 === peek })
        XCTAssertTrue(window.escape())
        XCTAssertFalse(window.isSempOpen)
        XCTAssertNotNil(window.activeTab.peek)
        XCTAssertTrue(peek.isActive)
        XCTAssertTrue(window.escape())
        XCTAssertNil(window.activeTab.peek)
    }

    // MARK: - Commands of a tab
    func testATabOffersWhatItsPlaceInTheStripAllows() {
        let window = window(.inbox)
        XCTAssertEqual(offered(window), [.close, .duplicate, .pin])
        window.newTab(.trash)
        XCTAssertEqual(offered(window), [.close, .closeOthers, .duplicate, .pin, .toSplit, .toNewWindow])
        window.selectTab(number: 1)
        XCTAssertEqual(offered(window), MacTabCommand.Kind.allCases)
        window.activeTabCommands.first { $0.id == .closeRight }?.run()
        XCTAssertEqual(pages(window), [.inbox])
        window.activeTabCommands.first { $0.id == .duplicate }?.run()
        XCTAssertEqual(pages(window), [.inbox, .inbox])
    }

    private func offered(_ window: MacWindowModel) -> [MacTabCommand.Kind] {
        window.activeTabCommands.filter(\.isEnabled).map(\.id)
    }
}

// MARK: - Leaving
extension MacWindowModelTests {

    func testAPageIsToldThatItLeftByWhateverTakesItOffTheScreen() {
        let steps: [(String, (MacWindowModel) -> Void)] = [
            ("another page", { $0.open(.habits) }),
            ("another tab", { $0.newTab(.habits) }),
            ("its tab closed", { $0.close($0.tabs[1].id) }),
            ("the window closed", { $0.retire() })
        ]
        for (name, step) in steps {
            let window = MacWindowModel(shell: nil, destination: .inbox)
            window.newTab(.trash)
            let page = window.current.context
            XCTAssertTrue(page.isActive, name)
            step(window)
            XCTAssertFalse(page.isActive, name)
        }
    }

    func testAPageOfAClosedTabThatLeavesDoesNotComeBackWithTheTab() {
        let window = MacWindowModel(shell: nil, destination: .inbox)
        window.newTab(.recordings)
        window.open(.project(id: "p"))
        let page = window.current
        let navigation = window.navigation(of: page)
        window.close(window.activeTabId)
        navigation.leave()
        window.reopenTab()
        XCTAssertEqual(window.current.destination, .recordings)
        XCTAssertFalse(window.activeTab.pages.contains(page))
    }

    func testAPageWhoseTabMovedToAnotherWindowStillLeaves() throws {
        let window = MacWindowModel(shell: nil, destination: .inbox)
        window.newTab(.recordings)
        window.open(.project(id: "p"))
        let page = window.current
        let navigation = window.navigation(of: page)
        var moved: MacWindowModel?
        window.openWindow = { moved = $0 }
        window.moveToNewWindow(window.activeTabId)
        let other = try XCTUnwrap(moved)
        _ = other.navigation(of: page)
        navigation.leave()
        XCTAssertEqual(other.current.destination, .recordings)
        XCTAssertEqual(window.current.destination, .inbox)
    }
}

// MARK: - Showing a page
extension MacWindowModelTests {

    func testShowingAPageClosesThePeekAndKeepsThePageOfTheSameItem() {
        let window = window(.inbox)
        window.open(.collectionItem(id: "n", databaseKey: nil))
        window.open(.item(kind: .task, id: "t"), .peek)
        window.showPage(.collectionItem(id: "n", databaseKey: "notes", spaceId: "s"))
        XCTAssertNil(window.activeTab.peek)
        XCTAssertEqual(history(window), [.inbox, .collectionItem(id: "n", databaseKey: nil)])
        window.showPage(.item(kind: .task, id: "t"))
        let kept = MacDestination.collectionItem(id: "n", databaseKey: nil)
        XCTAssertEqual(history(window), [.inbox, kept, .item(kind: .task, id: "t")])
    }
}
