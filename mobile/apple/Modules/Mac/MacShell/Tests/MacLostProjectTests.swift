import AppKit
import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacLostProjectTests: MacFollowTestCase {

    private let page = MacDestination.project(id: "p", spaceId: "s")

    override func setUp() async throws {
        try await super.setUp()
        lost.projectNames = ["s": "Cottage", "t": "Garden"]
    }

    func testThePageInFrontGoesBackAndATabWithNothingBeforeShowsTheStartPage() async throws {
        let back = makeWindow(.inbox)
        back.open(page)
        let alone = makeWindow(page)

        lost.send("s")
        try await wait { back.current.destination == .inbox }

        XCTAssertEqual(alone.current.destination, .start)
    }

    func testEveryPlaceThatHoldsSomethingOfTheProjectLetsItGo() async throws {
        shell.remember(sharedProject: "p", in: "s")
        let window = makeWindow(.tasks(TasksStart(projectId: "p")))
        window.open(.mail(MailListStart(projectId: "p")))
        window.open(.note(itemId: "n", spaceId: "s"))
        window.open(.habits)
        window.open(.item(kind: .task, id: "t", spaceId: "s"), .peek)
        window.newTab(page)
        window.closeActiveTab()

        lost.send("s")
        try await wait { window.tabs[0].pages.entries.count == 1 }

        XCTAssertEqual(history(window), [.habits])
        XCTAssertNil(window.activeTab.peek)
        XCTAssertFalse(window.canReopen)
        XCTAssertEqual(shell.recents.pages.map(\.destination), [.habits])
    }

    func testTheMailOfTheProjectGoesWithItWhereverItLies() async throws {
        let mail = MacDestination.projectMail(projectId: "p", spaceId: "s", thread: "t")
        let front = makeWindow(.inbox)
        front.open(mail)
        let behind = makeWindow(mail)
        behind.open(.habits)
        let peeked = makeWindow(.habits)
        peeked.open(mail, .peek)
        peeked.newTab(mail)
        peeked.closeActiveTab()
        let restored = makeWindow(mail)

        lost.send("s")
        try await wait { front.current.destination == .inbox && behind.tabs[0].pages.entries.count == 1 }

        XCTAssertEqual(history(behind), [.habits])
        XCTAssertNil(peeked.activeTab.peek)
        XCTAssertFalse(peeked.canReopen)
        XCTAssertEqual(restored.current.destination, .start)
    }

    func testTheWindowThatShowedItSaysItOnceAndTheOtherSaysNothing() async throws {
        let showing = makeWindow(page)
        showing.open(.item(kind: .task, id: "t", spaceId: "s"), .peek)
        let other = makeWindow(.habits)

        lost.send("s")
        try await wait { showing.lostNotice != nil }
        try await passes()

        XCTAssertEqual(showing.lostNotice?.names, ["Cottage"])
        XCTAssertNil(other.lostNotice)
    }

    func testTwoProjectsAreSaidTogetherAndOneWithoutANameAlone() async throws {
        let window = makeWindow(page)
        window.newTab(.project(id: "q", spaceId: "t"))
        window.open(.project(id: "q", spaceId: "t"), .peek)
        window.selectTab(number: 1)

        lost.send("s")
        try await wait { window.lostNotice != nil }
        window.selectTab(number: 2)
        lost.send("t")
        try await wait { window.lostNotice?.names.count == 2 }
        XCTAssertEqual(window.lostNotice?.names, ["Cottage", "Garden"])

        let nameless = makeWindow(.project(id: "u", spaceId: "u"))
        lost.send("u")
        try await wait { nameless.lostNotice != nil }
        XCTAssertEqual(nameless.lostNotice?.names, [nil])
    }

    func testAfterThePersonsOwnLeavingNothingIsSaidAndAfterARefusedOneItIs() async throws {
        for refused in [false, true] {
            let window = makeWindow(.project(id: "p\(refused)", spaceId: "s\(refused)"))
            MacOwnDepartures.shared.begin("p\(refused)")
            if refused { MacOwnDepartures.shared.cancel("p\(refused)") }

            lost.send("s\(refused)")
            try await wait { window.current.destination == .start }

            XCTAssertEqual(window.lostNotice != nil, refused)
        }
    }

    func testWithTheSharingOfTheProjectOpenOnlyTheSheetTells() async throws {
        let window = makeWindow(page)
        window.showSharing(projectId: "p")

        lost.send("s")
        try await wait { window.current.destination == .start }

        XCTAssertNil(window.lostNotice)
        XCTAssertEqual(window.sharing?.id, "p")
    }

    func testAPageSomebodyTypesInGoesAtOnce() async throws {
        let window = makeWindow(.note(itemId: "n", spaceId: "s"))
        let typed = window.current
        let token = hold(typed)

        lost.send("s")
        try await wait { window.current !== typed }

        XCTAssertEqual(window.current.destination, .start)
        withExtendedLifetime(token) {}
    }
    func testAProjectSeenOnlyInTheSidebarTakesItsListsWithIt() async throws {
        let row = CollectionRow(
            id: "tree", title: "Garden", group: nil, date: nil, subtitle: [], fileType: nil, spaceId: "s"
        )
        let tree = ProjectTreeRow(row: row, depth: 0, childCount: 0, expanded: true, dimmed: false, hasParent: false)
        let section = CollectionSection(
            kind: .option, key: "home", label: "Home", color: nil, rows: [row], tree: [tree]
        )
        models.collection = { _ in
            ScriptedCollectionScreenModel(state: CollectionState(phase: .content, sections: [section]))
        }
        models.overview = {
            ScriptedOverviewScreenModel(state: .content(OverviewContent(habitCount: 0, projects: [
                OverviewProject(id: "pinned", name: "Cottage", color: nil, status: nil, spaceId: "s", isShared: true)
            ])))
        }
        // The shell hears of the projects of its sidebar only once it has started.
        shell.start()
        let window = makeWindow(.inbox)
        window.open(.tasks(TasksStart(projectId: "tree")))
        window.open(.mail(MailListStart(projectId: "pinned")))
        try await wait { shell.sharedProjects["s"] == ["tree", "pinned"] }

        lost.send("s")

        try await wait { window.current.destination == .inbox }
        XCTAssertEqual(shell.recents.pages.map(\.destination), [.inbox])
    }

}

@MainActor
final class MacLostNoticeTests: MacShellViewTestCase {

    func testOneNamedOneUnnamedAndSeveralProjectsHaveTheirOwnWords() {
        let named = MacLostNotice(names: ["Cottage"])
        let unnamed = MacLostNotice(names: [nil])
        let several = MacLostNotice(names: ["Cottage", nil])

        XCTAssertEqual(named.title, unnamed.title)
        XCTAssertNotEqual(named.title, several.title)
        XCTAssertTrue(named.message.contains("Cottage"), named.message)
        XCTAssertFalse(unnamed.message.contains("Cottage"), unnamed.message)
        XCTAssertNotEqual(unnamed.message, several.message)
    }

    func testOkClearsTheNotice() async throws {
        let model = try await show()
        model.lostNotice = MacLostNotice(names: ["Cottage"])
        try await wait { window.attachedSheet != nil }

        let buttons = views(in: window.attachedSheet).compactMap { $0 as? NSButton }.filter { $0.action != nil }
        try XCTUnwrap(buttons.first).performClick(nil)

        try await wait { model.lostNotice == nil }
    }
}
