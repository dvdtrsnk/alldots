import AppKit
import CoreKit
import MacKit
@testable import MacNotes
import XCTest

/// Where the links of a note lead, and links that are pasted.
@MainActor
final class NoteLinkTests: XCTestCase {

    func testALinkOfAlldotsLeadsToItsPage() throws {
        let cases: [(String, String?, MacDestination?)] = [
            ("alldots://items/i1", nil, .item(id: "i1", databaseKey: nil)),
            ("Alldots://PAGE/p1", nil, .note(itemId: "p1")),
            ("alldots://items/i1", "s", .item(id: "i1", databaseKey: nil, spaceId: "s")),
            ("alldots://page/p1", "s", .note(itemId: "p1", spaceId: "s")),
            ("alldots://settings/x", nil, nil), ("alldots://items/", nil, nil), ("alldots://items", "s", nil),
            ("https://items/i1", nil, nil)
        ]
        for (address, spaceId, destination) in cases {
            let url = try XCTUnwrap(URL(string: address))
            XCTAssertEqual(NoteLink.destination(url, in: spaceId), destination, address)
        }
    }

    func testTheWayToASubpageLeadsToTheDetailsOfItsItem() {
        let day = JournalPageRef(kind: .day, period: "2026-12-22")
        let task = NoteEditorPathStep(itemId: "t", title: "", databaseKey: "tasks")
        let event = NoteEditorPathStep(itemId: "e", title: "", databaseKey: "events")
        let page = NoteEditorPathStep(itemId: "p", title: "", databaseKey: "pages")
        let diary = NoteEditorPathStep(itemId: "d", title: "", databaseKey: "journal", journalPage: day)
        let cases: [(NoteEditorPathStep, String?, MacDestination)] = [
            (task, nil, .item(kind: .task, id: "t")),
            (event, nil, .item(kind: .event, id: "e")),
            (page, nil, .note(itemId: "p")),
            (diary, nil, .journal(day)),
            (task, "s", .item(kind: .task, id: "t", spaceId: "s")),
            (page, "s", .note(itemId: "p", spaceId: "s")),
            // The diary is the person's own.
            (diary, "s", .journal(day))
        ]
        for (step, spaceId, destination) in cases {
            XCTAssertEqual(NoteLink.destination(step, in: spaceId), destination, step.itemId)
        }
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
        // A link in a text is the page of the tab in front, with no panel over it.
        XCTAssertEqual(shell.calls, [.showPage(.note(itemId: "p1"))])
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
