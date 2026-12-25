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
}
