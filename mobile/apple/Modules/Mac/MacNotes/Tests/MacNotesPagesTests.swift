import CoreKit
import MacKit
@testable import MacNotes
import XCTest

@MainActor
final class MacNotesPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacNotesPages.view(for: .note(itemId: "n1"), models: models))
        XCTAssertNil(MacNotesPages.view(for: .habits, models: models))
    }
}
