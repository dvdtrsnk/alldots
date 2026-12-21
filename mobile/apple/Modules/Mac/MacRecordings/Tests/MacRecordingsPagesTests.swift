import CoreKit
import MacKit
@testable import MacRecordings
import XCTest

@MainActor
final class MacRecordingsPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacRecordingsPages.view(for: .recordings, models: models))
        XCTAssertNil(MacRecordingsPages.view(for: .habits, models: models))
    }
}
