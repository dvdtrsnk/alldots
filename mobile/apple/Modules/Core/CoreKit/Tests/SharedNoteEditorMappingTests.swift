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
}
