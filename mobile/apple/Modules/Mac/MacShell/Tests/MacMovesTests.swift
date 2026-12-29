import AppKit
import CoreKit
@testable import DesignSystem
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacMovesTests: MacFollowTestCase {

    private let project = MacDestination.project(id: "p")
    private let shared = MacDestination.project(id: "p", spaceId: "s")

    func testEveryPlaceThatHoldsAPageFollowsItsItemInEveryWindow() async throws {
        let first = makeWindow(project)
        first.current.context.describe(title: "Alldots", icon: MacPageIcon(symbol: "star"))
        first.open(.habits)
        first.newTab(.inbox)
        first.open(project, .peek)
        first.newTab(project)
        first.closeActiveTab()
        first.togglePin(first.tabs[0].id)
        let second = makeWindow(project)
        let order = first.tabs.map(\.id)
        let active = first.activeTabId
        let before = first.tabs.flatMap(\.entries).map(\.id) + second.tabs.flatMap(\.entries).map(\.id)

        moved("p", nil, "s")
        try await wait { second.current.destination == shared }
        try await passes()

        XCTAssertEqual(first.tabs.map(\.id), order)
        XCTAssertEqual(first.activeTabId, active)
        XCTAssertTrue(first.tabs[0].isPinned)
        XCTAssertEqual(first.tabs[0].pages.entries.map(\.destination), [shared, .habits])
        XCTAssertEqual(first.tabs[0].pages.index, 1)
        XCTAssertEqual(first.tabs[0].pages.entries[0].context.title, "Alldots")
        XCTAssertEqual(first.tabs[0].pages.entries[0].context.icon, MacPageIcon(symbol: "star"))
        XCTAssertEqual(first.tabs[1].peek?.current.destination, shared)
        let after = first.tabs.flatMap(\.entries).map(\.id) + second.tabs.flatMap(\.entries).map(\.id)
        XCTAssertFalse(Set(after).contains(before[0]))
        XCTAssertFalse(shell.recents.pages.map(\.destination).contains(project))
        XCTAssertTrue(shell.recents.pages.map(\.destination).contains(shared))
        first.reopenTab()
        XCTAssertEqual(first.current.destination, shared)
    }

    func testAPageHeldInTheMainWindowWaitsUntilItIsLetGo() async throws {
        let window = makeWindow(.note(itemId: "p"))
        let stub = stubbed(window)
        let page = window.current
        let token = hold(page)

        moved("p", nil, "s")
        try await passes()

        XCTAssertIdentical(window.current, page)
        XCTAssertEqual(stub.resignations, 0)
        page.hold.release(token)
        try await wait { window.current.destination == .note(itemId: "p", spaceId: "s") }
    }

    func testAPageHeldWhereThePersonDoesNotTypeLosesTheKeyboard() async throws {
        for underSharing in [false, true] {
            let window = makeWindow(.note(itemId: "p\(underSharing)"))
            let stub = stubbed(window)
            stub.isMain = underSharing
            if underSharing { window.showSharing(projectId: "x") }
            let page = window.current
            let token = hold(page)
            stub.resigned = { page.hold.release(token) }

            moved("p\(underSharing)", nil, "s")
            try await wait { window.current.destination.spaceId == "s" }

            XCTAssertGreaterThan(stub.resignations, 0, "\(underSharing)")
            XCTAssertEqual(window.sharing?.id, underSharing ? "x" : nil)
        }
    }

    func testAPageWithAnOpenQuestionWaitsUntilItIsClosed() async throws {
        let window = makeWindow(project)
        let stub = stubbed(window)
        stub.shownSheet = NSWindow()
        let page = window.current

        moved("p", nil, "s")
        try await passes()
        XCTAssertIdentical(window.current, page)

        stub.shownSheet = nil
        try await wait { window.current.destination == shared }
    }

    func testAPageBehindTheSharingSheetMovesAndTheSheetStays() async throws {
        let window = makeWindow(project)
        let stub = stubbed(window)
        stub.shownSheet = NSWindow()
        window.showSharing(projectId: "p")

        moved("p", nil, "s")

        try await wait { window.current.destination == shared }
        XCTAssertEqual(window.sharing?.id, "p")
    }

    func testAWriteOnItsWayIsWaitedForTwoSecondsAtMost() async throws {
        let window = makeWindow(project)
        _ = stubbed(window)
        let page = window.current
        var isWriting = true
        MacPageWork.shared.keep(while: { isWriting })
        defer { isWriting = false }

        moved("p", nil, "s")
        try await passes()
        XCTAssertIdentical(window.current, page)

        try await Task.sleep(for: .seconds(2))
        XCTAssertEqual(window.current.destination, shared)
    }

    func testAPageThatIsNotMountedWaitsForNothing() async throws {
        let window = makeWindow(.inbox)
        window.newTab(.note(itemId: "p"), isBehind: true)
        let behind = window.tabs[1].pages.current
        let token = hold(behind)

        moved("p", nil, "s")

        try await wait { window.tabs[1].pages.current.destination == .note(itemId: "p", spaceId: "s") }
        withExtendedLifetime(token) {}
    }

    func testAProjectSharedAndTakenBackWhileItsPageIsHeldLeavesThePage() async throws {
        let window = makeWindow(project)
        let page = window.current
        let token = hold(page)

        moved("p", nil, "s")
        moved("p", "s", nil, everything: true)
        try await passes()
        page.hold.release(token)
        try await passes()

        XCTAssertIdentical(window.current, page)
    }

    func testTheSameItemTwiceAndManyAtOnceReplaceAPageOnce() async throws {
        let window = makeWindow(project)

        moved("p", nil, "s")
        moved("p", "s", "t")
        try await wait { window.current.destination == .project(id: "p", spaceId: "t") }
        let page = window.current
        moved("p", "s", "t")
        try await passes()

        XCTAssertIdentical(window.current, page)
        XCTAssertFalse(shell.recents.pages.map(\.destination).contains(shared))
    }

    func testEverythingMovesEveryPageOfTheTenantAndNoOther() async throws {
        let window = makeWindow(.note(itemId: "a", spaceId: "s"))
        window.newTab(.project(id: "p", spaceId: "s"))
        window.newTab(.project(id: "q"))
        window.newTab(.project(id: "r", spaceId: "t"))

        moved("p", "s", nil, everything: true)
        try await wait { window.tabs[0].pages.current.destination == .note(itemId: "a") }
        try await passes()

        XCTAssertEqual(pages(window), [
            .note(itemId: "a"), .project(id: "p"), .project(id: "q"), .project(id: "r", spaceId: "t")
        ])
    }

    func testARestoredWindowMovesWhenItsItemArrivesAndIsStoredSo() async throws {
        let stored = makeWindow(project).snapshot
        let window = MacWindowModel(shell: shell, snapshot: stored)

        moved("p", nil, "s")
        try await wait { window.current.destination == shared }

        let data = try XCTUnwrap(MacWindowSnapshot.data(of: [window.snapshot]))
        let back = MacWindowSnapshot.windows(from: data).map { MacWindowModel(shell: nil, snapshot: $0) }
        XCTAssertEqual(back.first?.current.destination, shared)
    }

    func testAGoneItemLeavesThePagesVisitedAndItsNameTheTabsBehind() async throws {
        let gone = MacDestination.note(itemId: "a", spaceId: "s")
        let other = MacDestination.note(itemId: "b", spaceId: "s")
        let window = makeWindow(gone)
        window.current.context.describe(title: "Secret", icon: nil)
        window.newTab(other)
        window.current.context.describe(title: "Kept", icon: nil)
        let inFront = makeWindow(gone)
        inFront.current.context.describe(title: "Secret", icon: nil)
        let named = SpaceItem(spaceId: "s", itemId: "a")
        try await wait { lost.namedItems.contains(named) }

        lost.send(named)
        try await wait { window.tabs[0].pages.current.context.title == nil }

        XCTAssertEqual(shell.recents.pages.map(\.destination), [other])
        XCTAssertEqual(MacRecents(defaults: defaults).pages.map(\.destination), [other])
        XCTAssertNil(window.snapshot.tabs[0].pages[0].title)
        XCTAssertEqual(window.snapshot.tabs[1].pages[0].title, "Kept")
        XCTAssertEqual(inFront.current.context.title, "Secret")
    }

    func testAGoneItemWhoseNameIsKeptNowhereIsNoLongerNamed() async throws {
        let window = makeWindow(.note(itemId: "a", spaceId: "s"))
        window.current.context.describe(title: "Secret", icon: nil)
        window.newTab(.inbox)
        let named = SpaceItem(spaceId: "s", itemId: "a")
        try await wait { lost.namedItems.contains(named) }

        lost.send(named)

        try await wait { !lost.namedItems.contains(named) }
        XCTAssertNil(window.tabs[0].pages.current.context.title)
    }

    private func stubbed(_ window: MacWindowModel) -> StubWindow {
        let stub = StubWindow()
        window.nativeWindow = { stub }
        return stub
    }
}
