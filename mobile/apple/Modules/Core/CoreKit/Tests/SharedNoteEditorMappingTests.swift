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
    func testWhetherTheMemberCanOnlyReadTheNoteReachesTheState() {
        for readOnly in [false, true] {
            XCTAssertEqual(SharedNoteEditorScreenModel.state(noteState(readOnly: readOnly)).readOnly, readOnly)
        }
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
            readOnly: false
        )
        XCTAssertEqual(SharedNoteEditorScreenModel.state(state).maxIndent, 3)
    }

    private func noteState(readOnly: Bool) -> SharedSDK.NoteEditorState {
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
            maxIndent: 3,
            readOnly: readOnly
        )
    }
}
