import CoreKit
import XCTest

@testable import NoteEditor

@MainActor
final class NoteSwipeIndentTests: XCTestCase {

    private let block = NoteEditorBlock(id: "d", type: .text, indent: 2)

    func testTheIndentStepIsValidOnlyBelowTheCeiling() {
        XCTAssertFalse(NoteSwipeStep.indent.isValid(for: block, indentCeiling: 2))
        XCTAssertTrue(NoteSwipeStep.indent.isValid(for: block, indentCeiling: 3))
    }

    func testASwipeIndentsOnlyBelowTheCeilingItWasGiven() {
        let interaction = NoteInteraction()
        interaction.dragged(block, by: CGSize(width: 60, height: 0), at: .zero, indentCeiling: 2)
        XCTAssertEqual(interaction.released(block), [])

        interaction.dragged(block, by: CGSize(width: 60, height: 0), at: .zero, indentCeiling: 3)
        XCTAssertEqual(interaction.released(block), [.shiftIndent(blockIds: ["d"], delta: 1)])
    }
}
