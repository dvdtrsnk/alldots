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
    func testATitleTypedOverAnotherOneNamesTheOneTheTypingBeganWith() throws {
        for shown in [nil, "Plan"] {
            let action = SharedNoteEditorScreenModel.action(.setTitle("Mine", shown: shown))
            let rename = try XCTUnwrap(action as? SharedSDK.NoteEditorActionSetTitle)
            XCTAssertEqual(rename.title, "Mine")
            XCTAssertEqual(rename.shown, shown)
        }
    }

    @MainActor
    func testTheEffectsMapToTheirSwiftCounterparts() {
        XCTAssertEqual(SharedNoteEditorScreenModel.effect(SharedSDK.NoteEditorEffectClose.shared), .close)
        XCTAssertEqual(
            SharedNoteEditorScreenModel.effect(SharedSDK.NoteEditorEffectTextChanged(markdown: "Note", shown: nil)),
            .textChanged("Note")
        )
        XCTAssertEqual(
            SharedNoteEditorScreenModel.effect(SharedSDK.NoteEditorEffectTextChanged(markdown: "Note", shown: "Old")),
            .textChanged("Note", shown: "Old")
        )
        XCTAssertEqual(
            SharedNoteEditorScreenModel.effect(
                SharedSDK.NoteEditorEffectOpenPage(pageId: "p2", title: "Sub", focusTitle: true)
            ),
            .openPage(pageId: "p2", title: "Sub", focusTitle: true)
        )
    }

    @MainActor
    func testWhetherTheMemberCanOnlyReadTheNoteReachesTheState() {
        for readOnly in [false, true] {
            XCTAssertEqual(SharedNoteEditorScreenModel.state(noteState(readOnly: readOnly)).readOnly, readOnly)
        }
    }

    @MainActor
    func testTheMarksOfAReviewReachTheState() {
        let review = SharedSDK.NoteEditorReview(added: ["a"], changed: ["c"], removed: [])
        let shown = SharedNoteEditorScreenModel.state(noteState(readOnly: false, review: review)).review
        XCTAssertEqual(shown, NoteEditorReview(added: ["a"], changed: ["c"]))
        XCTAssertEqual(shown?.mark(of: "a"), .added)
        XCTAssertEqual(shown?.mark(of: "c"), .changed)
        XCTAssertNil(shown?.mark(of: "x"))
        XCTAssertNil(SharedNoteEditorScreenModel.state(noteState(readOnly: false)).review)
    }

    @MainActor
    func testTheRemovedBlocksOfAReviewKeepTheirPlaces() throws {
        func kotlin(_ id: String) -> SharedSDK.NoteEditorBlock {
            SharedSDK.NoteEditorBlock(
                id: id, type: .text, indent: 0, done: false, runs: [], pageId: nil, marker: nil, toggle: false,
                isCode: false
            )
        }
        let review = SharedSDK.NoteEditorReview(added: [], changed: [], removed: [
            SharedSDK.NoteEditorGhost(beforeBlockId: "b", block: kotlin("x")),
            SharedSDK.NoteEditorGhost(beforeBlockId: nil, block: kotlin("y"))
        ])
        let shown = try XCTUnwrap(
            SharedNoteEditorScreenModel.state(noteState(readOnly: false, review: review)).review
        )

        XCTAssertEqual(shown.removed.map(\.id), ["x", "y"])
        XCTAssertEqual(shown.ghosts(before: "b").map(\.id), ["x"])
        XCTAssertEqual(shown.ghosts(before: nil).map(\.id), ["y"])
        let page = [NoteEditorBlock(kotlin("a")), NoteEditorBlock(kotlin("b"))]
        XCTAssertEqual(shown.firstPlace(in: page), "b")
        XCTAssertNil(shown.firstPlace(in: [page[0]]), "what was removed at the end has no block to stand before")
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
            caretMark: .code,
            maxIndent: 3,
            readOnly: false,
            canUndo: true,
            canRedo: false,
            path: [
                SharedSDK.NoteEditorPathStep(
                    itemId: "d", title: "", databaseKey: "journal",
                    journalPage: SharedSDK.JournalPageRef(kind: .day, period: "2026-12-22")
                )
            ],
            review: nil
        )
        let shown = SharedNoteEditorScreenModel.state(state)
        XCTAssertEqual(shown.maxIndent, 3)
        XCTAssertEqual(shown.caretMark, .code)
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
        let code = SharedSDK.NoteEditorBlock(
            id: "c", type: .text, indent: 0, done: false, runs: [], pageId: nil, marker: nil, toggle: false,
            isCode: true
        )
        XCTAssertTrue(NoteEditorBlock(code).isCode)
        XCTAssertEqual(NoteEditorBlock(code).shared, code)
        XCTAssertFalse(NoteEditorBlock(block.shared).isCode)
        XCTAssertFalse(try XCTUnwrap(actions[1] as? SharedSDK.NoteEditorActionSetRuns).appliesPrefix)
        XCTAssertTrue(actions[2] is SharedSDK.NoteEditorActionUndo)
        XCTAssertTrue(actions[3] is SharedSDK.NoteEditorActionRedo)
    }

    @MainActor
    func testAMovedStretchReachesTheNoteWithItsPlaces() throws {
        let block = NoteEditorBlock(id: "", type: .text, runs: [NoteEditorRun("one")])
        let action = SharedNoteEditorScreenModel.action(.typing(.moveRange(
            start: NoteEditorCaret(blockId: "a", offset: 1),
            end: NoteEditorCaret(blockId: "b", offset: 2),
            target: NoteEditorCaret(blockId: "c", offset: 3),
            blocks: [block]
        )))
        let moved = try XCTUnwrap(action as? SharedSDK.NoteEditorActionMoveRange)
        XCTAssertEqual(moved.start, SharedSDK.NoteEditorCaret(blockId: "a", offset: 1))
        XCTAssertEqual(moved.end, SharedSDK.NoteEditorCaret(blockId: "b", offset: 2))
        XCTAssertEqual(moved.target, SharedSDK.NoteEditorCaret(blockId: "c", offset: 3))
        XCTAssertEqual(moved.blocks.map(NoteEditorBlock.init), [block])
    }

    @MainActor
    func testAPasteAndATypedClosingMarkReachTheNoteWithTheirPlaces() throws {
        let end = NoteEditorCaret(blockId: "b", offset: 2)
        let paste = SharedNoteEditorScreenModel.action(.typing(.paste(blockId: "a", offset: 1, text: "x", end: end)))
        let pasted = try XCTUnwrap(paste as? SharedSDK.NoteEditorActionPaste)
        XCTAssertEqual(pasted.end, SharedSDK.NoteEditorCaret(blockId: "b", offset: 2))
        let atCaret = SharedNoteEditorScreenModel.action(.typing(.paste(blockId: "a", offset: 1, text: "x")))
        XCTAssertNil(try XCTUnwrap(atCaret as? SharedSDK.NoteEditorActionPaste).end)
        let typed = SharedNoteEditorScreenModel.action(
            .typing(.setRunsVerbatim(blockId: "a", runs: [NoteEditorRun("*b*")], closesMarkAt: 3))
        )
        XCTAssertEqual((typed as? SharedSDK.NoteEditorActionSetRuns)?.closesMarkAt?.intValue, 3)
    }

    func testPastedTextIsReadByTheSharedRules() {
        let into = NoteEditorBlock(id: "a", type: .todo, runs: [NoteEditorRun("x")])
        let blocks = NotePastedText.blocks("one\n  - **two**", into: into, keepsFormats: true)
        XCTAssertEqual(blocks.map(\.type), [.todo, .bullet])
        XCTAssertEqual(blocks[1].runs, [NoteEditorRun("two", bold: true)])
        XCTAssertEqual(NotePastedText.blocks("**one**", into: nil, keepsFormats: false)[0].text, "**one**")
    }

    @MainActor
    func testTheOutlineAnswersByTheSharedRules() {
        let outline = NoteOutline([
            NoteEditorBlock(id: "t", type: .toggle, runs: [NoteEditorRun("Plan")]),
            NoteEditorBlock(id: "c", type: .text, indent: 1),
            NoteEditorBlock(id: "d", type: .text, indent: 2),
            NoteEditorBlock(id: "h", type: .heading1, toggle: true)
        ])
        XCTAssertEqual(outline.rows(folded: ["t"]), [
            NoteOutline.Row(index: 0, folds: true, showsEmptyHint: false, end: 1),
            NoteOutline.Row(index: 3, folds: true, showsEmptyHint: true, end: 2)
        ])
        XCTAssertEqual(outline.withChildren(["c"]), ["c", "d"])
        XCTAssertEqual(outline.shiftable(["c"], by: -1), [])
        XCTAssertEqual(outline.shiftable(["d"], by: -1), ["d"])
        XCTAssertEqual(outline.revealing("d", folded: ["t", "h"]), ["h"])
        XCTAssertEqual(outline.dropLevels(before: 1, moving: ["h"], folded: []), 1...1)
    }

    private func noteState(
        readOnly: Bool, review: SharedSDK.NoteEditorReview? = nil
    ) -> SharedSDK.NoteEditorState {
        SharedSDK.NoteEditorState(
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
            caretMark: nil,
            maxIndent: 3,
            readOnly: readOnly,
            canUndo: false,
            canRedo: false,
            path: [],
            review: review
        )
    }
}
