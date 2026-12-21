import CoreKit
@testable import MacJournal
import MacKit
import XCTest

@MainActor
final class MacJournalPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacJournalPages.view(for: .journal(), models: models))
        XCTAssertNil(MacJournalPages.view(for: .habits, models: models))
    }
}
