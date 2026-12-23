import AppKit
import CoreKit
import MacKit
@testable import MacNotes
import XCTest

/// Where the links of a note lead, and links that are pasted.
@MainActor
final class NoteLinkTests: XCTestCase {

    func testALinkOfAlldotsLeadsToItsPage() throws {
        let cases: [(String, MacDestination?)] = [
            ("alldots://items/i1", .item(id: "i1", databaseKey: nil)),
            ("Alldots://PAGE/p1", .note(itemId: "p1")),
            ("alldots://settings/x", nil), ("alldots://items/", nil), ("alldots://items", nil),
            ("https://items/i1", nil)
        ]
        for (address, destination) in cases {
            XCTAssertEqual(NoteLink.destination(try XCTUnwrap(URL(string: address))), destination, address)
        }
    }

    func testTheWayToASubpageLeadsToTheDetailsOfItsItem() {
        let day = JournalPageRef(kind: .day, period: "2026-12-22")
        let cases: [(NoteEditorPathStep, MacDestination)] = [
            (NoteEditorPathStep(itemId: "t", title: "", databaseKey: "tasks"), .item(kind: .task, id: "t")),
            (NoteEditorPathStep(itemId: "e", title: "", databaseKey: "events"), .item(kind: .event, id: "e")),
            (NoteEditorPathStep(itemId: "p", title: "", databaseKey: "pages"), .note(itemId: "p")),
            (NoteEditorPathStep(itemId: "d", title: "", databaseKey: "journal", journalPage: day), .journal(day))
        ]
        for (step, destination) in cases { XCTAssertEqual(NoteLink.destination(step), destination, step.itemId) }
    }

    func testOnlyAWebAndAMailAddressAreHandedToTheSystem() {
        let note = NoteEditorFixture("one")
        let shell = RecordingMacNavigator()
        note.editor.apply(note.editor.options, navigator: shell.navigator)
        var opened: [String] = []
        note.editor.openURL = { opened.append($0.absoluteString) }
        let addresses = [
            "https://a.cz", "HTTP://a.cz", "mailto:a@b.cz", "file:///etc/hosts", "smb://server/share", "other-app://go",
            "javascript:alert(1)", "no scheme", "alldots://page/p1"
        ]
        for address in addresses { note.editor.openLink(address) }
        XCTAssertEqual(opened, ["https://a.cz", "HTTP://a.cz", "mailto:a@b.cz"])
        XCTAssertEqual(shell.calls.count, 1)
    }

    func testAPastedAddressLinksTheSelectionOrStandsForItself() {
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.setString("https://a.cz\n", forType: .string)
        let address = NoteEditorRun("https://a.cz", link: "https://a.cz")
        let cases: [(offset: Int, runs: [NoteEditorRun])] = [
            (0, [NoteEditorRun("see", link: "https://a.cz"), NoteEditorRun(" this")]),
            (3, [NoteEditorRun("see"), address, NoteEditorRun(" this")])
        ]
        for (offset, runs) in cases {
            let note = NoteEditorFixture("see this")
            note.select((0, offset), (0, 3))
            note.editor.paste(from: pasteboard)
            XCTAssertEqual(note.editor.state.blocks[0].runs, runs)
            note.checkText()
        }
    }

    func testALinkIsSetAndTakenAwayOverASelectionOfSeveralBlocksAsOneEdit() {
        let note = NoteEditorFixture("one\ntwo")
        note.select((0, 1), (1, 2))
        XCTAssertTrue(note.editor.linkEditor.canEdit)
        note.editor.linkEditor.save("a.cz")
        XCTAssertEqual(note.editor.state.blocks.map(\.runs), [
            [NoteEditorRun("o"), NoteEditorRun("ne", link: "https://a.cz")],
            [NoteEditorRun("tw", link: "https://a.cz"), NoteEditorRun("o")]
        ])
        note.editor.undo()
        XCTAssertEqual(note.editor.state.blocks.map(\.runs), [[NoteEditorRun("one")], [NoteEditorRun("two")]])
        note.editor.redo()
        note.select((0, 0), (1, 3))
        note.editor.linkEditor.save(nil)
        XCTAssertEqual(note.editor.state.blocks.map(\.runs), [[NoteEditorRun("one")], [NoteEditorRun("two")]])
    }

    func testACaretInALinkChangesOrRemovesTheWholeLink() {
        let note = NoteEditorFixture("see [this](https://a.cz)")
        note.place(0, 6)
        note.editor.linkEditor.save("https://b.cz")
        XCTAssertEqual(note.editor.state.blocks[0].runs, [
            NoteEditorRun("see "), NoteEditorRun("this", link: "https://b.cz")
        ])
        note.place(0, 6)
        note.editor.linkEditor.save(nil)
        XCTAssertEqual(note.editor.state.blocks[0].runs, [NoteEditorRun("see this")])
    }

    func testASubpageTakesNoLink() {
        let model = ScriptedNoteEditorScreenModel(state: NoteEditorState(
            phase: .content,
            blocks: [NoteEditorBlock(id: "a", type: .page, runs: [NoteEditorRun("Trip")], pageId: "p")],
            maxIndent: 5
        ))
        let note = NoteEditorFixture(model: model)
        note.place(0, 0)
        XCTAssertFalse(note.editor.linkEditor.canEdit)
    }
}
