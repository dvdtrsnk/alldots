import AppKit
import CoreKit
@testable import MacNotes
import XCTest

/// The editor's text view over the real shared note.
@MainActor
final class NoteEditorTests: XCTestCase {

    // MARK: - Typing
    func testMarkdownPrefixesTypedFastTurnTheLineAndKeepTheCaretBehindTheText() {
        let note = NoteEditorFixture("")
        note.type("# Title\n- one\ntwo\n\n[] do\n\n> said\n1. first\nsecond")
        XCTAssertEqual(note.lines, [
            "heading1: Title", "bullet: one", "bullet: two", "todo: do", "quote: said", "number: first",
            "number: second"
        ])
        XCTAssertEqual(note.caret, [6, 6])
    }

    func testAPrefixGivenBackByUndoStaysTextWhileTypingOn() {
        let note = NoteEditorFixture("")
        note.type("# ")
        XCTAssertEqual(note.lines, ["heading1: "])
        note.editor.undo()
        XCTAssertEqual(note.lines, ["text: # "])
        note.type("a b")
        XCTAssertEqual(note.lines, ["text: # a b"])
    }

    func testReturnSplitsReplacesASelectionAndShiftReturnStaysInTheBlock() {
        let note = NoteEditorFixture("- alpha\n- beta")
        note.select((0, 2), (1, 2))
        note.type("\n")
        XCTAssertEqual(note.lines, ["bullet: al", "bullet: ta"])
        XCTAssertEqual(note.caret, [1, 0])
        note.press(#selector(NSResponder.insertLineBreak(_:)))
        XCTAssertEqual(note.lines, ["bullet: al", "bullet: \nta"])
        XCTAssertEqual(note.caret, [1, 1])
    }

    func testBackspaceAtTheStartStepsOutAndThenJoinsTheBlockAbove() {
        let note = NoteEditorFixture("one\n\n- two")
        note.place(1, 0)
        note.press(#selector(NSResponder.deleteBackward(_:)))
        XCTAssertEqual(note.lines, ["text: one", "text: two"])
        note.press(#selector(NSResponder.deleteBackward(_:)))
        XCTAssertEqual(note.lines, ["text: onetwo"])
        XCTAssertEqual(note.caret, [0, 3])
        note.press(#selector(NSResponder.deleteBackward(_:)))
        XCTAssertEqual(note.lines, ["text: ontwo"])
    }

    func testDeleteAtTheEndTakesTheNextBlockIn() {
        let note = NoteEditorFixture("one\n\ntwo")
        note.place(0, 3)
        note.press(#selector(NSResponder.deleteForward(_:)))
        XCTAssertEqual(note.lines, ["text: onetwo"])
        XCTAssertEqual(note.caret, [0, 3])
    }

    func testTypingOverASelectionAcrossBlocksKeepsTheFormatsAroundIt() {
        let note = NoteEditorFixture("**bold** a\n\nplain\n\nb _slant_")
        note.select((0, 5), (2, 2))
        note.type("x")
        XCTAssertEqual(note.lines, ["text: bold xslant"])
        XCTAssertEqual(note.editor.state.blocks[0].runs, [
            NoteEditorRun("bold", bold: true), NoteEditorRun(" x"), NoteEditorRun("slant", italic: true)
        ])
        XCTAssertEqual(note.caret, [0, 6])
    }

    func testTabIndentsUnderTheBlockAboveOnlyAndTakesWhatIsUnderIt() {
        let note = NoteEditorFixture("- a\n- b\n  - c")
        note.place(1, 0)
        note.press(#selector(NSResponder.insertTab(_:)), times: 2)
        XCTAssertEqual(note.lines, ["bullet: a", ">bullet: b", ">>bullet: c"])
        note.press(#selector(NSResponder.insertBacktab(_:)))
        XCTAssertEqual(note.lines, ["bullet: a", "bullet: b", ">bullet: c"])
    }

    // MARK: - Input methods
    func testAComposedLetterReachesTheNoteOnceItIsComposed() {
        let note = NoteEditorFixture("")
        note.type("c")
        note.view.setMarkedText("ˇ", selectedRange: NSRange(location: 1, length: 0), replacementRange: .none)
        XCTAssertEqual(note.editor.state.blocks[0].text, "c")
        note.view.insertText("č", replacementRange: .none)
        XCTAssertFalse(note.view.hasMarkedText())
        XCTAssertEqual(note.lines, ["text: cč"])
    }

    func testAnInputMethodOverASelectionAcrossBlocksComposesInOne() {
        let note = NoteEditorFixture("one\n\ntwo")
        note.select((0, 1), (1, 1))
        note.view.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0), replacementRange: .none)
        note.view.insertText("é", replacementRange: .none)
        XCTAssertEqual(note.lines, ["text: oéwo"])
    }

    func testAChangeFromElsewhereWaitsForTheEndOfAComposition() {
        let note = NoteEditorFixture("one\n\ntwo")
        note.place(1, 3)
        note.view.setMarkedText("ˇ", selectedRange: NSRange(location: 1, length: 0), replacementRange: .none)
        note.editor.store.sendNow(.showText("zero\n\none\n\ntwo"))
        XCTAssertEqual(note.view.string, "one\ntwoˇ\n")
        note.view.insertText("č", replacementRange: .none)
        XCTAssertEqual(note.lines, ["text: zero", "text: one", "text: twoč"])
        XCTAssertEqual(note.caret, [2, 4])
    }

    func testAChangeFromElsewhereOfTheVeryLineBeingComposedIsKept() {
        let note = NoteEditorFixture("one\n\nlast words")
        note.place(1, 4)
        note.view.setMarkedText("ˇ", selectedRange: NSRange(location: 1, length: 0), replacementRange: .none)
        note.editor.store.sendNow(.showText("one\n\nmy last words here"))
        note.view.insertText("č", replacementRange: .none)
        XCTAssertEqual(note.lines, ["text: one", "text: my lastč words here"])
        XCTAssertEqual(note.caret, [1, 8])
    }

    // MARK: - Changes from elsewhere
    func testAChangeFromElsewhereLeavesTheCaretInItsText() {
        let note = NoteEditorFixture("one\n\ntwo words")
        note.place(1, 6)
        note.editor.store.sendNow(.showText("new\n\none\n\nmy two words"))
        XCTAssertEqual(note.lines, ["text: new", "text: one", "text: my two words"])
        XCTAssertEqual(note.caret, [2, 9])
    }

    // MARK: - Undo
    func testUndoTakesBackEditByEditAndRedoRepeatsThem() {
        let note = NoteEditorFixture("start")
        note.place(0, 5)
        note.type(" more\nnext")
        note.editor.undo()
        XCTAssertEqual(note.lines, ["text: start more", "text: "])
        note.editor.undo()
        XCTAssertEqual(note.lines, ["text: start more"])
        note.editor.undo()
        XCTAssertEqual(note.lines, ["text: start"])
        XCTAssertFalse(note.editor.canUndo)
        for _ in 0..<3 { note.editor.redo() }
        XCTAssertEqual(note.lines, ["text: start more", "text: next"])
        XCTAssertFalse(note.editor.canRedo)
    }

    // MARK: - Formats
    func testAMarkOnASelectionAcrossBlocksIsSetEverywhereAndThenTakenOffAsOneEdit() {
        let note = NoteEditorFixture("**one** two\n\nthree")
        note.select((0, 0), (1, 5))
        note.editor.toggle(.bold)
        XCTAssertEqual(note.editor.state.blocks.map(\.runs), [
            [NoteEditorRun("one two", bold: true)], [NoteEditorRun("three", bold: true)]
        ])
        XCTAssertEqual(note.editor.selectedFormat.marks, [.bold])
        note.editor.toggle(.bold)
        XCTAssertEqual(note.editor.state.blocks.map(\.runs), [[NoteEditorRun("one two")], [NoteEditorRun("three")]])
        note.editor.undo()
        note.editor.undo()
        XCTAssertEqual(note.editor.state.blocks[0].runs, [NoteEditorRun("one", bold: true), NoteEditorRun(" two")])
        note.checkText()
    }

    func testMarkdownMarksAroundAStretchFormatItAndTheTextBehindIsPlain() {
        let cases: [(String, NoteEditorRun)] = [
            ("**bold**", NoteEditorRun("bold", bold: true)),
            ("*slant*", NoteEditorRun("slant", italic: true)),
            ("~~gone~~", NoteEditorRun("gone", strike: true)),
            ("`code`", NoteEditorRun("code", code: true)),
            ("[text](https://a.cz)", NoteEditorRun("text", link: "https://a.cz"))
        ]
        for (typed, run) in cases {
            let note = NoteEditorFixture("")
            note.type("a \(typed) b")
            XCTAssertEqual(note.editor.state.blocks[0].runs, [NoteEditorRun("a "), run, NoteEditorRun(" b")], typed)
            note.checkText()
        }
        let note = NoteEditorFixture("")
        note.type("2 * 3 * 4 snake_case_name ** x")
        XCTAssertEqual(note.lines, ["text: 2 * 3 * 4 snake_case_name ** x"])
    }

    func testThreeBackQuotesStartCodeThatReturnGoesOnInUntilAnEmptyLine() {
        let note = NoteEditorFixture("")
        note.type("```let a\nlet b\n\nafter")
        XCTAssertEqual(note.lines, ["text: let a\nlet b", "text: after"])
        XCTAssertEqual(note.editor.state.blocks.map(\.runs), [
            [NoteEditorRun("let a\nlet b", code: true)], [NoteEditorRun("after")]
        ])
        XCTAssertTrue(note.view.corrects)
        note.place(0, 2)
        XCTAssertFalse(note.view.corrects)
    }

    func testTextTypedBehindALinkIsNotPartOfIt() {
        let note = NoteEditorFixture("see [this](https://a.cz)")
        note.place(0, 8)
        note.type("!")
        XCTAssertEqual(note.editor.state.blocks[0].runs, [
            NoteEditorRun("see "), NoteEditorRun("this", link: "https://a.cz"), NoteEditorRun("!")
        ])
    }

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

    func testTheWholeNoteDeletedLeavesAnEmptyLineToWriteOn() {
        let note = NoteEditorFixture("# a\n\nb\n\nc")
        note.press(#selector(NSResponder.selectAll(_:)), times: 2)
        note.view.insertText("", replacementRange: note.view.selectedRange())
        XCTAssertEqual(note.lines, ["heading1: "])
        note.type("x")
        XCTAssertEqual(note.lines, ["heading1: x"])
    }

    // MARK: - Long notes
    func testALongNoteOpensAndTakesTypingWithoutDelay() {
        let chapter = "## Chapter\n\nSome **bold** text, a [link](https://a.cz) and more.\n\n- one\n- two\n\n1. first"
        let clock = ContinuousClock()
        var note: NoteEditorFixture?
        let opened = clock.measure {
            note = NoteEditorFixture([String](repeating: chapter, count: 120).joined(separator: "\n\n"))
            _ = note?.view.height(forWidth: 700)
        }
        guard let note else { return XCTFail("No note") }
        XCTAssertEqual(note.editor.rows.count, 600)
        note.place(300, 0)
        let typed = clock.measure { note.type(String(repeating: "quick words ", count: 10)) }
        XCTAssertLessThan(opened, .seconds(1))
        XCTAssertLessThan(typed / 120, .milliseconds(30))
    }

    // MARK: - Writing
    func testTypedTextReachesTheOwnerOfTheNote() async throws {
        let note = NoteEditorFixture("one")
        note.place(0, 3)
        note.type(" two")
        note.editor.send(.flush)
        for _ in 0..<200 where note.written.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(note.written, ["one two"])
    }
}

private extension NSRange {

    /// "Where the selection is", as input methods say it.
    static let none = NSRange(location: NSNotFound, length: 0)
}
