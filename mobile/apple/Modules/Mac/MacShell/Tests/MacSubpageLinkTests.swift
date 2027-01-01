import CoreKit
import MacKit
import XCTest

@testable import MacShell

/// A link to a subpage opens its page of notes.
@MainActor
final class MacSubpageLinkTests: MacFollowTestCase {

    func testALinkToASubpageOpensItsNoteAndAnyOtherItemItsPage() async {
        let above = NoteEditorPathStep(itemId: "p", title: "Project", databaseKey: "projects")
        let cases: [(String?, String?, MacDestination)] = [
            ("pages", nil, .note(itemId: "i")),
            (nil, "pages", .note(itemId: "i")),
            (nil, "people", .collectionItem(id: "i", databaseKey: nil))
        ]
        for (named, kept, expected) in cases {
            models.pagePath = { [above] id in
                [above, NoteEditorPathStep(itemId: id, title: "Item", databaseKey: kept)]
            }
            let window = makeWindow(.inbox)

            window.showPage(.item(id: "i", databaseKey: named))
            await opened(window)

            XCTAssertEqual(window.current.destination, expected, "\(named ?? "-") \(kept ?? "-")")
        }
    }

    func testALinkThePersonNavigatedAwayFromOpensNothing() async {
        models.pagePath = { id in [NoteEditorPathStep(itemId: id, title: "Item", databaseKey: "pages")] }
        let window = makeWindow(.inbox)

        window.showPage(.item(id: "i", databaseKey: nil))
        window.open(.trash)
        for _ in 0..<20 { await Task.yield() }

        XCTAssertEqual(window.current.destination, .trash)
    }

    func testALinkOpenedInANewTabStillOpensAfterItsTabMovedOn() async {
        models.pagePath = { id in [NoteEditorPathStep(itemId: id, title: "Item", databaseKey: "pages")] }
        let window = makeWindow(.inbox)

        window.open(.item(id: "a", databaseKey: nil), .newTab)
        window.open(.trash)
        for _ in 0..<20 where window.tabs.count == 1 { await Task.yield() }

        XCTAssertEqual(window.tabs.map { $0.pages.current.destination }, [.trash, .note(itemId: "a")])
    }

    func testTheLaterOfTwoWaitingLinksIsTheOneOpened() async {
        models.pagePath = { id in [NoteEditorPathStep(itemId: id, title: "Item", databaseKey: "pages")] }
        let window = makeWindow(.inbox)

        window.showPage(.item(id: "a", databaseKey: nil))
        window.showPage(.item(id: "b", databaseKey: nil))
        for _ in 0..<20 { await Task.yield() }

        XCTAssertEqual(window.current.destination, .note(itemId: "b"))
    }

    func testAskingForThePageInFrontDropsAWaitingLink() async {
        models.pagePath = { id in [NoteEditorPathStep(itemId: id, title: "Item", databaseKey: "pages")] }
        let window = makeWindow(.note(itemId: "here"))

        window.showPage(.item(id: "a", databaseKey: nil))
        window.showPage(.note(itemId: "here"))
        for _ in 0..<20 { await Task.yield() }

        XCTAssertEqual(window.current.destination, .note(itemId: "here"))
    }

    func testAWayThatCannotBeReadOpensNothing() async {
        models.pagePath = { _ in nil }
        let window = makeWindow(.inbox)

        window.showPage(.item(id: "a", databaseKey: nil))
        for _ in 0..<20 { await Task.yield() }

        XCTAssertEqual(window.current.destination, .inbox)
    }

    func testALinkToASubpageInThePeekOpensItsNoteThere() async throws {
        models.pagePath = { id in [NoteEditorPathStep(itemId: id, title: "Item", databaseKey: "pages")] }
        let window = makeWindow(.inbox)
        window.open(.item(kind: .task, id: "t"), .peek)
        let peeked = try XCTUnwrap(window.shownPeek?.current)

        window.open(.item(id: "a", databaseKey: nil), .current, from: peeked)
        for _ in 0..<20 where window.shownPeek?.current === peeked { await Task.yield() }

        XCTAssertEqual(window.shownPeek?.current.destination, .note(itemId: "a"))
    }

    func testAPeekThePersonClosedIsNotOpenedAgainByAWaitingLink() async throws {
        models.pagePath = { id in [NoteEditorPathStep(itemId: id, title: "Item", databaseKey: "pages")] }
        let ways: [(MacWindowModel, MacPageEntry) -> Void] = [
            { window, _ in window.closePeek() }, { $0.closePeek(of: $1) }
        ]
        for close in ways {
            let window = makeWindow(.inbox)
            window.open(.item(kind: .task, id: "t"), .peek)
            let peeked = try XCTUnwrap(window.shownPeek?.current)

            window.open(.item(id: "a", databaseKey: nil), .peek)
            close(window, peeked)
            for _ in 0..<20 { await Task.yield() }

            XCTAssertNil(window.shownPeek)
            XCTAssertEqual(window.current.destination, .inbox)
        }
    }

    func testALinkForTheTabStillOpensAfterItsPeekWasClosed() async {
        models.pagePath = { id in [NoteEditorPathStep(itemId: id, title: "Item", databaseKey: "pages")] }
        let window = makeWindow(.inbox)
        window.open(.item(kind: .task, id: "t"), .peek)

        window.open(.item(id: "a", databaseKey: nil), .current)
        window.closePeek()
        await opened(window)

        XCTAssertEqual(window.current.destination, .note(itemId: "a"))
    }

    func testAnItemCountsAsShownElsewhereOnlyWhileAnotherWindowIsOpenOnIt() {
        let window = makeWindow(.inbox)
        let other = makeWindow(.note(itemId: "n"))
        XCTAssertTrue(window.isShownInAnotherWindow("n"))
        XCTAssertFalse(other.isShownInAnotherWindow("n"))

        other.retire()

        XCTAssertFalse(window.isShownInAnotherWindow("n"))
    }

    func testAPageItsPlaceNoLongerShowsShowsNoPage() {
        let window = makeWindow(.inbox)
        let left = window.current
        window.open(.trash)

        window.navigation(of: left).showPage(.start)

        XCTAssertEqual(window.current.destination, .trash)
    }

    private func opened(_ window: MacWindowModel) async {
        for _ in 0..<20 where window.current.destination == .inbox { await Task.yield() }
    }
}
