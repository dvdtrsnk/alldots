import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the note editor bridge's mapping of the actions a screen around a note sends it, with Kotlin values.
final class SharedNoteEditorMappingTests: XCTestCase {

    @MainActor
    func testTheTextItsOwnerHoldsReachesTheNote() throws {
        let shown = try XCTUnwrap(
            SharedNoteEditorScreenModel.action(.showText("Note 78")) as? SharedSDK.NoteEditorActionShowText
        )
        XCTAssertEqual(shown.markdown, "Note 78")
    }

    @MainActor
    func testTheEffectsMapToTheirSwiftCounterparts() {
        XCTAssertEqual(SharedNoteEditorScreenModel.effect(SharedSDK.NoteEditorEffectClose.shared), .close)
        XCTAssertEqual(
            SharedNoteEditorScreenModel.effect(SharedSDK.NoteEditorEffectTextChanged(markdown: "Note")),
            .textChanged("Note")
        )
        XCTAssertEqual(
            SharedNoteEditorScreenModel.effect(
                SharedSDK.NoteEditorEffectOpenPage(pageId: "p2", title: "Sub", focusTitle: true)
            ),
            .openPage(pageId: "p2", title: "Sub", focusTitle: true)
        )
    }

    @MainActor
    func testTheDeepestIndentOfTheNoteReachesTheState() {
        let state = SharedSDK.NoteEditorState(
            phase: .content,
            failure: nil,
            title: "Note",
            titleEditable: false,
            blocks: [],
            wordCount: 0,
            lastEditedAt: nil,
            saving: false,
            working: false,
            problem: nil,
            problemFailure: nil,
            caret: nil,
            caretRequest: 0,
            maxIndent: 3,
            canUndo: true,
            canRedo: false,
            path: [
                SharedSDK.NoteEditorPathStep(
                    itemId: "d", title: "", databaseKey: "journal",
                    journalPage: SharedSDK.JournalPageRef(kind: .day, period: "2026-12-22")
                )
            ]
        )
        let shown = SharedNoteEditorScreenModel.state(state)
        XCTAssertEqual(shown.maxIndent, 3)
        XCTAssertTrue(shown.canUndo)
        XCTAssertFalse(shown.canRedo)
        XCTAssertEqual(shown.path, [
            NoteEditorPathStep(
                itemId: "d", title: "", databaseKey: "journal",
                journalPage: JournalPageRef(kind: .day, period: "2026-12-22")
            )
        ])
    }

    @MainActor
    func testTypingReachesTheNoteWithTheTextItWasTypedIn() throws {
        let typed = SharedNoteEditorScreenModel.action(
            .typing(.setRuns(blockId: "a", runs: [NoteEditorRun("two K")], from: [NoteEditorRun("two")]))
        )
        let action = try XCTUnwrap(typed as? SharedSDK.NoteEditorActionSetRuns)
        XCTAssertEqual(action.runs.map(\.text), ["two K"])
        XCTAssertEqual(action.from?.map(\.text), ["two"])
        XCTAssertTrue(action.appliesPrefix)
        let verbatim = SharedNoteEditorScreenModel.action(
            .typing(.setRunsVerbatim(blockId: "a", runs: [], from: [NoteEditorRun("two")]))
        )
        XCTAssertEqual((verbatim as? SharedSDK.NoteEditorActionSetRuns)?.from?.map(\.text), ["two"])
        let plain = SharedNoteEditorScreenModel.action(.typing(.setRuns(blockId: "a", runs: [])))
        XCTAssertNil(try XCTUnwrap(plain as? SharedSDK.NoteEditorActionSetRuns).from)
    }

    @MainActor
    func testAReplacedStretchReachesTheNoteWithItsBlocks() throws {
        let block = NoteEditorBlock(
            id: "x", type: .todo, indent: 1, done: true, runs: [NoteEditorRun("Buy", bold: true)]
        )
        let action = SharedNoteEditorScreenModel.action(.batch([
            .typing(.replaceRange(
                start: NoteEditorCaret(blockId: "a", offset: 1),
                end: NoteEditorCaret(blockId: "b", offset: 2),
                blocks: [block]
            )),
            .typing(.setRunsVerbatim(blockId: "a", runs: [])),
            .undo,
            .redo
        ]))
        let actions = try XCTUnwrap(action as? SharedSDK.NoteEditorActionBatch).actions
        let replaced = try XCTUnwrap(actions[0] as? SharedSDK.NoteEditorActionReplaceRange)
        XCTAssertEqual(replaced.start, SharedSDK.NoteEditorCaret(blockId: "a", offset: 1))
        XCTAssertEqual(replaced.end, SharedSDK.NoteEditorCaret(blockId: "b", offset: 2))
        XCTAssertEqual(replaced.blocks.map(NoteEditorBlock.init), [block])
        XCTAssertFalse(try XCTUnwrap(actions[1] as? SharedSDK.NoteEditorActionSetRuns).appliesPrefix)
        XCTAssertTrue(actions[2] is SharedSDK.NoteEditorActionUndo)
        XCTAssertTrue(actions[3] is SharedSDK.NoteEditorActionRedo)
    }
}
