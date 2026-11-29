import CoreKit
import XCTest

@testable import NoteEditor

final class NoteEditorVariantTests: XCTestCase {

    // MARK: - Tests
    func testALightNoteStylesOnlyABlockWithTextByASwipeAndAFullPageEveryBlock() {
        let cases: [(runs: [NoteEditorRun], light: Bool)] = [
            ([], false),
            ([NoteEditorRun("  ")], false),
            ([NoteEditorRun("\n")], false),
            ([NoteEditorRun("Buy milk")], true),
            ([NoteEditorRun(""), NoteEditorRun("a")], true)
        ]
        for item in cases {
            let block = NoteEditorBlock(id: "b1", type: .text, runs: item.runs)
            XCTAssertEqual(NoteEditorVariant.light.stylesBySwipe(block), item.light, "\(item.runs)")
            XCTAssertTrue(NoteEditorVariant.full.stylesBySwipe(block), "\(item.runs)")
        }
    }
}
