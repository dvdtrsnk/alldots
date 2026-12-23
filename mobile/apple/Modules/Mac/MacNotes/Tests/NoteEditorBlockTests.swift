import AppKit
import CoreKit
import MacKit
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

    func testABlockIsAddedBesideTheCaretFromItsMenu() throws {
        let note = NoteEditorFixture("one\n\ntwo")
        note.place(0, 1)
        let add = { (key: String.LocalizationValue) in
            let title = String(localized: key, bundle: Bundle(for: NoteEditor.self))
            let menu = note.editor.blockMenu(note.editor.touchedBlockIds)
            let item = try XCTUnwrap(menu.items.first { $0.title == title }, title)
            _ = try XCTUnwrap(item.target).perform(item.action, with: item)
        }
        try add("notes.menu.addBelow")
        note.type("under")
        try add("notes.menu.addAbove")
        note.type("over")
        XCTAssertEqual(note.lines, ["text: one", "text: over", "text: under", "text: two"])
    }

    func testADraggedBlockGoesWhereItIsLetGoOfAfterTheNoteChanged() throws {
        let note = NoteEditorFixture("one\n\ntwo\n\nthree")
        let ids = [note.editor.rows.rows[0].block.id]
        let place = { NSPoint(x: 0, y: note.view.rowRect($0).maxY - 1) }
        let drop = { note.editor.handle.drop(ids, level: 0, from: .zero, to: $0) }
        XCTAssertEqual(drop(place(1))?.target, 2)
        // A block that comes above while the pointer rests puts another one under it.
        note.editor.insertBlock(besides: note.editor.rows.rows[2].block.id, above: false)
        note.editor.delete([note.editor.rows.rows[1].block.id])
        XCTAssertEqual(drop(place(1))?.target, 2)
        note.editor.delete(ids)
        XCTAssertNil(drop(place(0)))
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

    func testTextDroppedInItsOwnNoteMovesAndWithOptionIsCopied() {
        // What the text view offers as the source of a drag, whole and with Option held.
        for (mask, lines) in [
            (NSDragOperation([.copy, .generic]), ["text:  two", "text: threeone"]),
            (.copy, ["text: one two", "text: threeone"])
        ] {
            let note = NoteEditorFixture("one two\n\nthree")
            note.select((0, 0), (0, 3))
            let end = note.view.caretRect(at: note.editor.rows.textRange(1).upperBound)
            let drag = ScriptedDrag(note.view, mask, at: note.view.convert(NSPoint(x: end.minX, y: end.midY), to: nil))
            note.view.writeSelection(to: drag.draggingPasteboard, types: note.view.writablePasteboardTypes)
            XCTAssertTrue(note.view.performDragOperation(drag))
            XCTAssertEqual(note.lines, lines)
            drag.draggingPasteboard.releaseGlobally()
        }
    }

    func testDraggedTextKeepsItsFormatsAndTypesInAnotherNote() {
        let source = NoteEditorFixture("# Head\n\n**bold** x")
        source.select((0, 0), (1, 6))
        let target = NoteEditorFixture("")
        let drag = ScriptedDrag(source.view, .copy, at: target.view.convert(NSPoint(x: 50, y: 5), to: nil))
        source.view.writeSelection(to: drag.draggingPasteboard, types: source.view.writablePasteboardTypes)
        XCTAssertTrue(target.view.performDragOperation(drag))
        XCTAssertEqual(target.lines, ["heading1: Head", "text: bold x"])
        XCTAssertEqual(target.editor.state.blocks[1].runs, [NoteEditorRun("bold", bold: true), NoteEditorRun(" x")])
        drag.draggingPasteboard.releaseGlobally()
    }

    func testASubpageOpensWhereTheKeysOfTheClickSaidEvenWhenTheyAreUpAgain() throws {
        let note = NoteEditorFixture("one")
        let shell = RecordingMacNavigator()
        note.editor.apply(note.editor.options, navigator: shell.navigator)
        let block = try XCTUnwrap(note.editor.rows.rows.first?.block)
        let page = MacDestination.note(itemId: "p1")
        note.editor.openPage(block, .newTab)
        note.editor.show(subpage: page, isNew: false)
        note.editor.openPage(block, nil)
        note.editor.show(subpage: page, isNew: false)
        note.editor.openPage(block, .backgroundTab)
        note.editor.show(subpage: page, isNew: true)
        XCTAssertEqual(shell.calls, [.open(page, .newTab), .open(page, .current), .open(page, .current)])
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
