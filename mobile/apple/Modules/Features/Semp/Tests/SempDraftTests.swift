import CoreKit
import XCTest

@testable import SempFeature

/// Mentions keep their place, or go, as the text around them is edited.
final class SempDraftTests: XCTestCase {

    private let suggestion = SempMentionSuggestion(
        itemId: "item", databaseId: "db", databaseKey: "tasks", kind: .task, title: "Plan"
    )

    private func mention(at start: Int) -> SempDraftMention {
        SempDraftMention(start: start, length: 5, itemId: "item", databaseId: "db", title: "Plan")
    }

    func testChoosingReplacesWhatWasTypedAfterTheAtWithTheToken() {
        let draft = SempDraft(text: "see @pl now", caret: 7).choosing(suggestion, from: 4)

        XCTAssertEqual(draft.text, "see @Plan  now")
        XCTAssertEqual(draft.mentions, [mention(at: 4)])
        XCTAssertEqual(draft.caret, 10)
    }

    func testEditsAroundAMention() {
        let draft = SempDraft(text: "a @Plan b", mentions: [mention(at: 2)], caret: 9)
        struct Case {
            let new: String
            let caret: Int
            let starts: [Int]
            var text: String?
            var expectedCaret: Int?
        }
        let cases = [
            // typed before it
            Case(new: "xa @Plan b", caret: 1, starts: [3]),
            // typed after it
            Case(new: "a @Plan bc", caret: 10, starts: [2]),
            // Backspace at its end takes the whole token
            Case(new: "a @Pla b", caret: 6, starts: [], text: "a  b", expectedCaret: 2),
            // text put inside it makes it plain text
            Case(new: "a @Plxan b", caret: 6, starts: []),
            // the space after it goes alone
            Case(new: "a @Planb", caret: 7, starts: [2])
        ]
        for expected in cases {
            let edited = draft.edited(to: expected.new, caret: expected.caret)

            XCTAssertEqual(edited.text, expected.text ?? expected.new, expected.new)
            XCTAssertEqual(edited.mentions.map(\.start), expected.starts, expected.new)
            XCTAssertEqual(edited.caret, expected.expectedCaret ?? expected.caret, expected.new)
        }
    }

    func testPositionsCountUtf16Units() {
        let draft = SempDraft(text: "👍 @pl", caret: 6).choosing(suggestion, from: 3)

        XCTAssertEqual(draft.mentions.map(\.start), [3])
        XCTAssertEqual(draft.edited(to: "👍👍 @Plan ", caret: 4).mentions.map(\.start), [5])
    }

    func testAMentionLinksToItsItem() throws {
        let text = SempItemLink.text("see @Plan", mentions: [
            SempEntryMention(start: 4, length: 5, itemId: "item", databaseKey: "tasks")
        ])
        let link = try XCTUnwrap(text.runs.compactMap(\.link).first)

        XCTAssertEqual(SempItemLink.itemId(of: link), "item")
        XCTAssertNil(SempItemLink.itemId(of: try XCTUnwrap(URL(string: "https://example.com/items/1"))))
    }

    func testAFileKeepsItsBytesAndTakesItsTypeFromItsName() {
        let data = Data([1, 2, 3])
        let file = SempPickedFile.converting(data, type: .pdf, name: "a.pdf")

        XCTAssertEqual(file, SempPickedFile(name: "a.pdf", mimeType: "application/pdf", data: data))
        XCTAssertEqual(SempPickedFile.converting(data, type: nil, name: "a").mimeType, "application/octet-stream")
    }
}
