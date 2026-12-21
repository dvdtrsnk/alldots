import CoreKit
import MacKit
@testable import MacSleep
import XCTest

@MainActor
final class MacSleepPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacSleepPages.view(for: .sleep(), models: models))
        XCTAssertNil(MacSleepPages.view(for: .habits, models: models))
    }
}
