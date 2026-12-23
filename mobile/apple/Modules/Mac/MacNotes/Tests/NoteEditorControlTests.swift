import AppKit
import CoreKit
@testable import MacNotes
import XCTest

/// The slash menu, the handle of a block and the markers, by keyboard and by assistive apps.
@MainActor
final class NoteEditorControlTests: XCTestCase {

    // MARK: - Slash menu
    func testAnEntryOfTheSlashMenuChangesAnEmptyLineAndFollowsAWrittenOne() {
        let cases: [(NoteSlashMenu.Entry, empty: [String], written: [String])] = [
            (.kind(.init(type: .bullet)), ["bullet: "], ["text: word ", "bullet: "]),
            (.kind(.init(type: .heading2, toggle: true)), ["heading2: "], ["text: word ", "heading2: "]),
            (.kind(.init(type: .text)), ["text: "], ["text: word "]),
            (.code, ["text: "], ["text: word ", "text: "]),
            (.duplicate, ["text: ", "text: "], ["text: word ", "text: word "]),
            (.delete, ["text: "], ["text: "])
        ]
        for (entry, empty, written) in cases {
            for (start, lines) in [("", empty), ("word ", written)] {
                let note = NoteEditorFixture("")
                note.type(start + "/")
                XCTAssertTrue(note.editor.slashMenu.isOpen)
                note.editor.slashMenu.pick(entry)
                XCTAssertFalse(note.editor.slashMenu.isOpen)
                XCTAssertEqual(note.lines, lines, "\(entry) after “\(start)”")
                note.type("y")
                XCTAssertEqual(note.lines.filter { $0.contains("y") }.count, 1, "\(entry) after “\(start)”")
            }
        }
    }

    func testCodeOfTheSlashMenuTakesAnEmptyLineAndLeavesTheTextAroundIt() {
        let cases: [(text: String, caret: Int, lines: [String])] = [
            ("Hello", 0, ["text: y", "text: Hello"]),
            ("word more", 5, ["text: word ", "text: y", "text: more"])
        ]
        for (text, caret, lines) in cases {
            let note = NoteEditorFixture(text)
            note.select((0, caret), (0, caret))
            note.type("/")
            note.editor.slashMenu.pick(.code)
            note.type("y")
            XCTAssertEqual(note.lines, lines, "“\(text)” at \(caret)")
            let code = note.editor.state.blocks.first { $0.text == "y" }
            XCTAssertEqual(code?.runs.map(\.code), [true])
        }
    }

    func testTheSlashMenuFindsEntriesByNameWithoutAccentsAndByTheirOtherNames() {
        let kinds = { (query: String, offersSubpages: Bool) in
            NoteSlashMenu.sections(matching: query, offersSubpages: offersSubpages).flatMap(\.entries)
        }
        let heading = NoteBlockKind(type: .heading1)
        XCTAssertTrue(kinds(heading.title.uppercased(), false).contains(.kind(heading)))
        XCTAssertTrue(kinds("códe", false).contains(.code))
        for alias in NoteBlockKind(type: .todo).aliases {
            XCTAssertTrue(kinds(alias, false).contains(.kind(.init(type: .todo))), alias)
        }
        XCTAssertFalse(kinds("", false).contains(.kind(.init(type: .page))))
        XCTAssertTrue(kinds("", true).contains(.kind(.init(type: .page))))
        XCTAssertEqual(kinds("nothing is called this", true), [])
    }

    // MARK: - Commands
    func testFormatsAreClearedByAKeyAndAPartIsColouredFromTheMenu() throws {
        let note = NoteEditorFixture("**bold** text")
        note.select((0, 0), (0, 4))
        let key = try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0, windowNumber: 0, context: nil,
            characters: "\\", charactersIgnoringModifiers: "\\", isARepeat: false, keyCode: 42
        ))
        XCTAssertTrue(note.view.performKeyEquivalent(with: key))
        XCTAssertEqual(note.editor.state.blocks[0].runs, [NoteEditorRun("bold text")])
        note.select((0, 0), (0, 4))
        let red = try XCTUnwrap(note.editor.colorMenu().items.last { $0.action != nil })
        _ = try XCTUnwrap(red.target).perform(red.action, with: red)
        let runs = note.editor.state.blocks[0].runs
        XCTAssertEqual(runs.map(\.text), ["bold", " text"])
        XCTAssertNotNil(runs[0].color)
        XCTAssertNil(runs[1].color)
    }

    // MARK: - Assistive apps
    func testTheNameOfABoxFollowsTheTextOfItsLine() throws {
        let note = NoteEditorFixture("- [ ] do")
        let box = try XCTUnwrap(note.editor.accessibilityMarkers().first as? NoteMarkerElement)
        XCTAssertEqual(box.accessibilityLabel(), "do")
        note.place(0, 2)
        note.type(" it")
        XCTAssertEqual(box.accessibilityLabel(), "do it")
    }

    func testThePlusBesideABlockIsPressedWithoutThePointer() throws {
        let note = NoteEditorFixture("one\n\ntwo")
        var options = note.editor.options
        options.gutter = NoteBlockHandle.width
        note.editor.apply(options, navigator: note.editor.navigator)
        note.view.hoveredRow = 0
        note.editor.handle.update()
        let plus = try XCTUnwrap(note.view.subviews.first {
            $0.accessibilityIdentifier() == MacNotesIdentifiers.add
        })
        XCTAssertTrue(plus.accessibilityPerformPress())
        XCTAssertEqual(note.lines, ["text: one", "text: ", "text: two"])
        XCTAssertTrue(note.editor.slashMenu.isOpen)
        note.editor.slashMenu.close()
    }
}
