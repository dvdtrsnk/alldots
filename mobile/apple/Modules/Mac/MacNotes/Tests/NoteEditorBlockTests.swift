import AppKit
import CoreKit
@testable import MacNotes
import XCTest

/// Whole blocks in the editor's text view: folded, selected, moved, added and taken away.
@MainActor
final class NoteEditorBlockTests: XCTestCase {

    // MARK: - Toggles
    func testAClosedToggleHidesWhatIsUnderItAndReturnGoesOnAfterIt() {
        let note = NoteEditorFixture(
            "<!-- alldots:block type=toggle -->\nfold\n\n<!-- alldots:block type=text indent=1 -->\nin"
        )
        let toggle = note.editor.rows.rows[0].block.id
        note.place(1, 1)
        note.editor.toggleFold(toggle)
        XCTAssertEqual(note.lines, ["toggle: fold"])
        XCTAssertEqual(note.caret, [0, 4])
        note.type("\nnext")
        XCTAssertEqual(note.lines, ["toggle: fold", "toggle: next"])
        note.editor.toggleFold(toggle)
        XCTAssertEqual(note.lines, ["toggle: fold", ">text: in", "toggle: next"])
    }

    // MARK: - Blocks
    func testSelectedBlocksMoveDuplicateAndGoWithWhatIsUnderThem() {
        let note = NoteEditorFixture("- a\n  - b\n- c")
        note.place(0, 0)
        note.press(#selector(NSResponder.cancelOperation(_:)))
        XCTAssertEqual(note.editor.blockSelection?.indices(in: note.editor.rows), 0...1)
        note.editor.moveChosen(upward: false)
        XCTAssertEqual(note.lines, ["bullet: c", "bullet: a", ">bullet: b"])
        note.editor.duplicate(note.editor.chosenBlockIds)
        XCTAssertEqual(note.lines, ["bullet: c", "bullet: a", ">bullet: b", "bullet: a", ">bullet: b"])
        XCTAssertEqual(note.editor.blockSelection?.indices(in: note.editor.rows), 3...4)
        note.editor.delete(note.editor.chosenBlockIds)
        XCTAssertEqual(note.lines, ["bullet: c", "bullet: a", ">bullet: b"])
        XCTAssertEqual(note.caret, [2, 1])
    }

    func testOutdentingLeavesWhatIsUnderABlockAtTheFirstLevel() {
        let note = NoteEditorFixture("- a\n  - b\n    - c")
        note.place(0, 0)
        note.press(#selector(NSResponder.insertBacktab(_:)))
        XCTAssertEqual(note.lines, ["bullet: a", ">bullet: b", ">>bullet: c"])
        note.place(1, 0)
        note.press(#selector(NSResponder.insertBacktab(_:)))
        XCTAssertEqual(note.lines, ["bullet: a", "bullet: b", ">bullet: c"])
    }

    func testABlockIsAddedUnderAndOverAnother() {
        let note = NoteEditorFixture("- a\n  - b\n- c")
        note.editor.insertBlock(besides: note.editor.rows.rows[0].block.id, above: false)
        note.type("under")
        note.editor.insertBlock(besides: note.editor.rows.rows[3].block.id, above: true)
        note.type("over")
        note.editor.insertBlock(besides: note.editor.rows.rows[0].block.id, above: true)
        note.type("top")
        XCTAssertEqual(
            note.lines, ["bullet: top", "bullet: a", ">bullet: b", "text: under", "text: over", "bullet: c"]
        )
    }

    func testTextDraggedInsideTheNoteMovesAsOneEdit() {
        let note = NoteEditorFixture("one two\n\nthree\n\nfour")
        note.select((0, 3), (1, 3))
        let caret = { NoteEditorCaret(blockId: note.editor.rows.rows[$0].block.id, offset: $1) }
        note.editor.moveSelection(to: caret(2, 4))
        XCTAssertEqual(note.lines, ["text: oneee", "text: four two", "text: thr"])
        note.editor.undo()
        XCTAssertEqual(note.lines, ["text: one two", "text: three", "text: four"])
        note.select((0, 0), (0, 3))
        note.editor.moveSelection(to: caret(0, 7))
        XCTAssertEqual(note.lines[0], "text:  twoone")
        note.select((0, 0), (1, 1))
        note.editor.moveSelection(to: caret(1, 4))
        XCTAssertEqual(note.lines, ["text: hre twoone", "text: te", "text: four"])
    }

    func testSelectedBlocksThatAreGoneAreNotSelectedAnyMore() {
        let note = NoteEditorFixture("one\n\ntwo\n\nthree")
        note.place(1, 0)
        note.editor.selectBlocks()
        note.editor.store.sendNow(.showText("one"))
        XCTAssertNil(note.editor.blockSelection)
        XCTAssertEqual(note.lines, ["text: one"])
    }

    func testTheWholeNoteDeletedLeavesAnEmptyLineToWriteOn() {
        let note = NoteEditorFixture("# a\n\nb\n\nc")
        note.press(#selector(NSResponder.selectAll(_:)), times: 2)
        note.view.insertText("", replacementRange: note.view.selectedRange())
        XCTAssertEqual(note.lines, ["heading1: "])
        note.type("x")
        XCTAssertEqual(note.lines, ["heading1: x"])
    }
}
