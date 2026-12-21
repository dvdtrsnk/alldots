import CoreKit
import MacKit
@testable import MacSemp
import XCTest

@MainActor
final class MacSempPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacSempPages.view(for: .semp(), models: models))
        XCTAssertNil(MacSempPages.view(for: .habits, models: models))
    }
}
