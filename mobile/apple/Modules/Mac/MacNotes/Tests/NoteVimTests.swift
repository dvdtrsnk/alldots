import AppKit
import MacKit
@testable import MacNotes
import XCTest

/// The Vim mode over a note, whose lines are blocks.
@MainActor
final class NoteVimTests: XCTestCase {

    func testWholeLinesAreBlocksThatKeepTheirTypes() {
        let cases: [(keys: String, lines: [String], line: UInt)] = [
            ("dd", ["bullet: two", "text: three"], #line),
            ("yyp", ["heading1: one", "heading1: one", "bullet: two", "text: three"], #line),
            ("yyjP", ["heading1: one", "heading1: one", "bullet: two", "text: three"], #line),
            ("jox", ["heading1: one", "bullet: two", "bullet: x", "text: three"], #line),
            ("jOx", ["heading1: one", "bullet: x", "bullet: two", "text: three"], #line),
            ("j>>", ["heading1: one", ">bullet: two", "text: three"], #line),
            ("jVj>", ["heading1: one", ">bullet: two", ">text: three"], #line)
        ]
        for test in cases {
            let fixture = NoteEditorFixture("# one\n- two\n\nthree")
            fixture.place(0, 0)
            press(test.keys, in: fixture)
            XCTAssertEqual(fixture.lines, test.lines, test.keys, line: test.line)
        }
    }

    func testAnIndentReachesAOneCharacterLastBlock() {
        let fixture = NoteEditorFixture("- x\n- a\n- b")
        fixture.place(1, 0)
        press("Vj>", in: fixture)
        XCTAssertEqual(fixture.lines, ["bullet: x", ">bullet: a", ">bullet: b"])
    }

    func testAClosedToggleTakesWhatItHidesAlong() {
        let fixture = NoteEditorFixture("- one\n  - hidden\n- two")
        fixture.editor.toggleFold(fixture.editor.rows.rows[0].block.id)
        fixture.place(0, 0)
        press("dd", in: fixture)
        XCTAssertEqual(fixture.lines, ["bullet: two"])
    }

    func testYankingAndPastingLeaveTheClipboardAsItWas() {
        let items = ["first", "second"].map { text in
            let item = NSPasteboardItem()
            item.setString(text, forType: .string)
            return item
        }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects(items)
        let fixture = NoteEditorFixture("one\n\ntwo")
        fixture.place(0, 0)
        press("\"ayy\"ap", in: fixture)
        XCTAssertEqual(
            NSPasteboard.general.pasteboardItems?.compactMap { $0.string(forType: .string) }, ["first", "second"]
        )
    }

    private func press(_ keys: String, in fixture: NoteEditorFixture) {
        let engine = MacVimEngine(buffer: fixture.view.makeVimBuffer(), memory: MacVimMemory())
        for character in keys {
            let key = MacVimKey(character)
            if engine.handle(key) == .passThrough, engine.mode.isTyping {
                fixture.type(String(character))
            }
        }
    }
}
