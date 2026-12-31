import AppKit
import CoreKit
@testable import MacNotes
import XCTest

/// What a reply of Semp changed, as the note shows it.
@MainActor
final class NoteReviewTests: XCTestCase {

    private let blocks = ["a", "b"].map { NoteEditorBlock(id: $0, type: .text, runs: [NoteEditorRun($0)]) }

    func testTheRowsTakeTheMarksAndTheRemovedBlocksOfAReviewAndLoseThemWithIt() async {
        let gone = NoteEditorBlock(id: "x", type: .text, runs: [NoteEditorRun("gone")])
        let last = NoteEditorBlock(id: "y", type: .text, runs: [NoteEditorRun("last")])
        let review = NoteEditorReview(added: ["a"], changed: ["b"], removed: [
            NoteEditorGhost(beforeBlockId: "b", block: gone), NoteEditorGhost(beforeBlockId: nil, block: last)
        ])
        let model = ScriptedNoteEditorScreenModel(state: state(review))
        let note = NoteEditorFixture(model: model)
        await until { note.editor.rows.rows.first?.mark != nil }

        let marked = note.editor.rows.rows
        XCTAssertEqual(marked.map(\.mark), [.added, .changed])
        XCTAssertEqual(marked.map { $0.removedAbove.map(\.id) }, [[], ["x"]])
        XCTAssertEqual(marked.map { $0.removedBelow.map(\.id) }, [[], ["y"]])
        XCTAssertEqual(marked.map { $0.roomAbove > 0 }, [false, true])
        XCTAssertEqual(marked.map { $0.roomBelow > 0 }, [false, true])
        XCTAssertTrue(note.editor.hasRevealedChange)

        model.publish(state(nil))
        await until { note.editor.rows.rows.first?.mark == nil }

        let plain = note.editor.rows.rows
        XCTAssertEqual(plain.map(\.mark), [nil, nil])
        XCTAssertEqual(plain.map { $0.roomAbove + $0.roomBelow }, [0, 0])
        XCTAssertFalse(note.editor.hasRevealedChange)
    }

    /// Marks can reach a page before the blocks they name, which are then still to be scrolled to.
    func testMarksOfNoBlockOnThePageAreWaitedForUnlessSomethingWasRemovedAtItsEnd() async {
        let gone = NoteEditorBlock(id: "x", type: .text, runs: [NoteEditorRun("gone")])
        let cases: [(NoteEditorReview, Bool)] = [
            (NoteEditorReview(added: ["later"]), false),
            (NoteEditorReview(removed: [NoteEditorGhost(beforeBlockId: nil, block: gone)]), true)
        ]
        for (review, reveals) in cases {
            let note = NoteEditorFixture(model: ScriptedNoteEditorScreenModel(state: state(review)))
            await until { note.editor.rows.rows.count == 2 }

            XCTAssertEqual(note.editor.hasRevealedChange, reveals)
        }
    }

    func testAReviewDrawsTheTogglesOverItsChangesOpenAndTheyCloseWithIt() async {
        let blocks = [
            NoteEditorBlock(id: "outer", type: .toggle, runs: [NoteEditorRun("outer")]),
            NoteEditorBlock(id: "inner", type: .toggle, indent: 1, runs: [NoteEditorRun("inner")]),
            NoteEditorBlock(id: "deep", type: .text, indent: 2, runs: [NoteEditorRun("deep")]),
            NoteEditorBlock(id: "after", type: .text, runs: [NoteEditorRun("after")])
        ]
        let gone = NoteEditorBlock(id: "x", type: .text, runs: [NoteEditorRun("gone")])
        let reviews = [
            NoteEditorReview(changed: ["deep"]),
            NoteEditorReview(removed: [NoteEditorGhost(beforeBlockId: "deep", block: gone)])
        ]
        for review in reviews {
            let page = { NoteEditorState(phase: .content, blocks: blocks, maxIndent: 5, review: $0) }
            let model = ScriptedNoteEditorScreenModel(state: page(nil))
            let note = NoteEditorFixture(model: model)
            await until { note.editor.rows.rows.count == 4 }
            note.editor.toggleFold("inner")
            note.editor.toggleFold("outer")
            XCTAssertEqual(shown(note), ["outer", "after"])

            /// Waits for the state, which the editor would miss if the next one took its place.
            func show(_ review: NoteEditorReview?) async {
                model.publish(page(review))
                await until { note.editor.state.review == review }
            }

            await show(review)
            XCTAssertEqual(shown(note), ["outer", "inner", "deep", "after"])
            XCTAssertTrue(note.editor.hasRevealedChange)
            await show(nil)
            XCTAssertEqual(shown(note), ["outer", "after"])

            await show(review)
            note.editor.toggleFold("outer")
            await show(nil)
            XCTAssertEqual(shown(note), ["outer", "after"], "closed by the person")

            await show(review)
            note.editor.toggleFold("outer")
            note.editor.toggleFold("outer")
            await show(nil)
            XCTAssertEqual(shown(note), ["outer", "inner", "after"], "outer stays open as the person left it")
        }
    }

    func testTheCaretAndASelectionLeaveWhatClosesWithTheMarks() async {
        let blocks = [
            NoteEditorBlock(id: "t", type: .toggle, runs: [NoteEditorRun("t")]),
            NoteEditorBlock(id: "deep", type: .text, indent: 1, runs: [NoteEditorRun("deep")]),
            NoteEditorBlock(id: "after", type: .text, runs: [NoteEditorRun("after")])
        ]
        let review = NoteEditorReview(changed: ["deep"])
        for selectsBlocks in [false, true] {
            let page = { NoteEditorState(phase: .content, blocks: blocks, maxIndent: 5, review: $0) }
            let model = ScriptedNoteEditorScreenModel(state: page(nil))
            let note = NoteEditorFixture(model: model)
            await until { note.editor.rows.rows.count == 3 }
            note.editor.toggleFold("t")
            model.publish(page(review))
            await until { note.editor.state.review == review }
            note.place(1, 2)
            if selectsBlocks { note.editor.blockSelection = NoteBlockSelection("deep") }

            model.publish(page(nil))
            await until { note.editor.state.review == nil }

            XCTAssertEqual(shown(note), ["t", "after"])
            XCTAssertNil(note.editor.blockSelection)
            XCTAssertEqual(note.caret, [0, 1])
        }
    }

    func testAToggleClickedOverACompositionClosesAtOnce() async {
        let blocks = [
            NoteEditorBlock(id: "t", type: .toggle, runs: [NoteEditorRun("t")]),
            NoteEditorBlock(id: "deep", type: .text, indent: 1, runs: [NoteEditorRun("deep")]),
            NoteEditorBlock(id: "after", type: .text, runs: [NoteEditorRun("after")])
        ]
        let model = ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .content, blocks: blocks, maxIndent: 5))
        let note = NoteEditorFixture(model: model)
        await until { note.editor.rows.rows.count == 3 }
        note.place(2, 0)
        note.view.setMarkedText("ˇ", selectedRange: NSRange(location: 1, length: 0), replacementRange: .none)

        note.editor.toggleFold("t")

        XCTAssertFalse(note.view.hasMarkedText())
        XCTAssertTrue(note.editor.isFolded("t"))
        XCTAssertFalse(shown(note).contains("deep"))
    }

    private func shown(_ note: NoteEditorFixture) -> [String] {
        note.editor.rows.rows.map(\.block.id)
    }

    private func state(_ review: NoteEditorReview?) -> NoteEditorState {
        NoteEditorState(phase: .content, blocks: blocks, maxIndent: 5, review: review)
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}
