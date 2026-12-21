import CoreKit
import MacKit
@testable import MacMail
import XCTest

@MainActor
final class MacMailPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacMailPages.view(for: .mail(), models: models))
        XCTAssertNil(MacMailPages.view(for: .habits, models: models))
    }
}
