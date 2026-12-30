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

    private func opened(_ window: MacWindowModel) async {
        for _ in 0..<20 where window.current.destination == .inbox { await Task.yield() }
    }
}
